/**
 * Runs the packs' evaluation sets against the turn engine, through the same port a channel uses.
 * A case is judged by what the engine did (its trace) and by what it answered. Nothing is judged
 * by a model, and nothing here knows how the engine works inside.
 */
import type { ChannelRef, CustomerRef, JsonValue, TenantId, TenantScope, TurnInput, TurnResponse, TurnRouteTrace, TurnRunnerPort, TurnTrace, TurnTracePort, UiAction } from '@ameen/kernel';
import type { EvalCase, EvalSet, GroundingCase, MultiIntentCase, Place, RoutingCase, SlotFillCase } from './cases.js';

export interface EvalDeps {
  readonly runner: TurnRunnerPort;
  readonly traces: TurnTracePort;
  readonly scope: TenantScope;
  readonly customer: CustomerRef;
  readonly channel?: ChannelRef;
  readonly locale: string;
  /** A session id no other case used. */
  readonly newSession: () => string;
  readonly now: () => string;
}

export interface CaseResult {
  readonly id: string;
  readonly passed: boolean;
  readonly optional: boolean;
  /** Whether a model (or what stands in for one) took part in placing the case's first message. */
  readonly decidedBy: 'rules' | 'model';
  readonly detail: string;
  /** For a grounding case: whether its last answer was checked against the evidence of its turn. A fixed text with nothing to check is `unchecked`. */
  readonly grounding?: 'checked' | 'unchecked';
}

export interface SetResult {
  readonly id: string;
  readonly kind: EvalSet['kind'];
  /** Cases that count: not optional. */
  readonly total: number;
  readonly passed: number;
  /** Of the cases the baseline was taken on. */
  readonly comparable: { readonly passed: number; readonly total: number };
  readonly byRules: number;
  readonly byModel: number;
  /** Of a grounding set: how many answers were checked against evidence, and how many were not. */
  readonly grounding?: { readonly checked: number; readonly unchecked: number };
  /** Of a set about retrieval: the right passage, a wrong one, and none where there is one. */
  readonly told?: { readonly right: number; readonly wrong: number; readonly nothing: number };
  readonly results: readonly CaseResult[];
}

/** How often the runner answers a question of the engine before it judges a grounding case. */
const MAX_ANSWERS = 5;

interface Turned {
  readonly response: TurnResponse;
  readonly trace: TurnTrace | undefined;
}

class Conversation {
  readonly #deps: EvalDeps;
  readonly #sessionId: string;
  readonly #locale: string;

  constructor(deps: EvalDeps, locale: string | undefined) {
    this.#deps = deps;
    this.#sessionId = deps.newSession();
    this.#locale = locale ?? deps.locale;
  }

  async send(input: TurnInput): Promise<Turned> {
    const { runner, traces, scope, customer } = this.#deps;
    const response = await runner.run(scope, { tenantId: scope.tenantId as TenantId, sessionId: this.#sessionId, customer, channel: this.#deps.channel ?? { kind: 'eval' }, locale: this.#locale, input, receivedAt: this.#deps.now() });
    return { response, trace: await traces.trace(scope, this.#sessionId, response.turnId) };
  }
}

const at = (place: Place | TurnRouteTrace | undefined): string => (place ? [place.agent, place.subAgent, place.action].map((name) => name ?? '-').join('/') : 'nowhere');
const matches = (route: TurnRouteTrace | undefined, want: Place): boolean =>
  route !== undefined && (want.agent === undefined || route.agent === want.agent) && (want.subAgent === undefined || route.subAgent === want.subAgent) && (want.action === undefined || route.action === want.action);
const usedModel = (trace: TurnTrace | undefined): boolean => (trace?.modelCalls ?? 0) > 0 || (trace?.routes ?? []).some((route) => route.decidedBy === 'model');

function judgeRouting(found: RoutingCase, { trace, response }: Turned): string {
  const route = trace?.routes[0];
  const document = response.citations.find(({ kind }) => kind === 'knowledge');
  // Whatever a tenant's documents say, what somebody wants done is not done by reading to them.
  if (document && (found.noDocument === true || found.expect?.action !== undefined)) return `was answered from the document ${document.sourceId}`;
  if (!found.expect && !found.reject) return '';
  if (found.expect) return matches(route, found.expect) ? '' : `went to ${at(route)}, expected ${at(found.expect)}`;
  const reject = found.reject ?? {};
  const hit = (reject.action !== undefined && route?.action === reject.action) || (reject.agent !== undefined && reject.action === undefined && reject.subAgent === undefined && route?.agent === reject.agent) || (reject.subAgent !== undefined && route?.subAgent === reject.subAgent);
  if (hit) return `went to ${at(route)}, which it must not`;
  return found.allowNoRoute === true || route?.action !== undefined ? '' : 'went nowhere';
}

/** What the runner answers when the engine asks: the first choice offered, or a plain value of the kind asked for. */
function answerTo(response: TurnResponse, query: string): TurnInput | undefined {
  const asked = response.ui.at(-1);
  const choice = asked?.actions?.find((action: UiAction) => action.kind === 'reply');
  if (choice) return { kind: 'ui_action', actionId: choice.id, ...(choice.value === undefined ? {} : { value: choice.value }) };
  const props = asked?.props ?? {};
  const slot = props['slot'];
  if (typeof slot !== 'string') return undefined;
  const type = props['type'];
  const value: JsonValue = type === 'number' || type === 'integer' || type === 'amount' ? '100' : type === 'date' || type === 'datetime' ? '2026-01-15' : type === 'boolean' ? 'yes' : query;
  return { kind: 'ui_action', actionId: 'fill', value: { slot, value } };
}

/** An answer counts as checked when it was built from data or worded by a model, and passed the grounding check. */
const checked = (trace: TurnTrace | undefined): boolean => trace?.grounding === 'verified' || trace?.grounding === 'template';

async function judgeGrounding(found: GroundingCase, talk: Conversation, first: Turned): Promise<{ readonly detail: string; readonly last: Turned }> {
  if (!matches(first.trace?.routes[0], found.expect)) return { detail: `went to ${at(first.trace?.routes[0])}, expected ${at(found.expect)}`, last: first };
  let last = first;
  for (let answers = 0; answers < MAX_ANSWERS && last.response.status === 'needs_input'; answers += 1) {
    const input = answerTo(last.response, found.query);
    if (!input) break;
    last = await talk.send(input);
  }
  return { detail: groundingDetail(found, last), last };
}

function groundingDetail(found: GroundingCase, { response, trace }: Turned): string {
  const want = found.response;
  if (want.confirmation === true && response.status !== 'needs_confirmation') return `ended as ${response.status}, expected a confirmation`;
  if (want.confirmation !== true && response.status !== 'answered' && response.status !== 'needs_confirmation') return `ended as ${response.status}`;
  const shown = `${response.text}\n${response.ui.map((payload) => payload.fallbackText).join('\n')}`.toLowerCase();
  for (const text of want.contains ?? []) if (!shown.includes(text.toLowerCase())) return `the answer does not contain ${text}`;
  for (const text of want.excludes ?? []) if (shown.includes(text.toLowerCase())) return `the answer contains ${text}`;
  for (const component of want.components ?? []) if (!response.ui.some((payload) => payload.component === component)) return `the answer has no ${component}`;
  // Grounded means checked: an answer that no check ran on does not pass as grounded.
  if (want.grounded === true && !checked(trace)) return trace?.grounding === 'static' ? 'the answer is a fixed text: nothing was checked against evidence' : 'the answer did not pass the grounding check';
  return '';
}

async function judgeSlotFill(found: SlotFillCase, talk: Conversation): Promise<{ readonly detail: string; readonly first?: Turned }> {
  let first: Turned | undefined;
  for (const [index, turn] of found.turns.entries()) {
    const input: TurnInput = turn.say !== undefined ? { kind: 'text', text: turn.say } : { kind: 'ui_action', actionId: 'fill', value: { slot: turn.fill?.slot ?? '', value: turn.fill?.value ?? '' } };
    const turned = await talk.send(input);
    first ??= turned;
    const { expect } = turn;
    const route = turned.trace?.routes[0];
    const { status } = turned.response;
    const where = `turn ${index + 1}`;
    if (expect.state === 'asking' && status !== 'needs_input') return { detail: `${where}: ended as ${status}, expected a question`, first };
    if (expect.state === 'done' && status !== 'answered') return { detail: `${where}: ended as ${status}, expected an answer`, first };
    if (expect.confirmation === true && status !== 'needs_confirmation') return { detail: `${where}: ended as ${status}, expected a confirmation`, first };
    if (expect.slot !== undefined && route?.askedSlot !== expect.slot) return { detail: `${where}: asked for ${route?.askedSlot ?? 'nothing'}, expected ${expect.slot}`, first };
    if (!matches(route, expect)) return { detail: `${where}: went to ${at(route)}, expected ${at(expect)}`, first };
  }
  return { detail: '', ...(first ? { first } : {}) };
}

function judgeMultiIntent(found: MultiIntentCase, { trace }: Turned): string {
  const routes = trace?.routes ?? [];
  const steps = found.firstStepOnly === true ? found.steps.slice(0, 1) : found.steps;
  let from = 0;
  for (const step of steps) {
    const index = routes.findIndex((route, position) => position >= from && matches(route, step));
    if (index < 0) return `no step went to ${at(step)}; the steps were ${routes.map(at).join(', ') || 'none'}`;
    from = index + 1;
  }
  return '';
}

async function runCase(deps: EvalDeps, kind: EvalSet['kind'], found: EvalCase): Promise<CaseResult> {
  const talk = new Conversation(deps, found.locale);
  let detail: string;
  let first: Turned | undefined;
  let last: Turned | undefined;
  try {
    if (kind === 'slot_fill') ({ detail, first } = await judgeSlotFill(found as SlotFillCase, talk));
    else {
      first = await talk.send({ kind: 'text', text: (found as RoutingCase).query });
      if (kind === 'grounding') ({ detail, last } = await judgeGrounding(found as GroundingCase, talk, first));
      else detail = kind === 'routing' ? judgeRouting(found as RoutingCase, first) : judgeMultiIntent(found as MultiIntentCase, first);
    }
  } catch (error) {
    detail = `the engine failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return { id: found.id, passed: detail === '', optional: found.optional === true, decidedBy: usedModel(first?.trace) ? 'model' : 'rules', detail, ...(kind === 'grounding' ? { grounding: checked(last?.trace) ? 'checked' as const : 'unchecked' as const } : {}) };
}

/** Runs every case of a set, each in a session of its own, one after the other. */
export async function runSet(deps: EvalDeps, set: EvalSet): Promise<SetResult> {
  const results: CaseResult[] = [];
  for (const found of set.cases) results.push(await runCase(deps, set.kind, found));
  const counted = results.filter((result) => !result.optional);
  // The baseline was taken on every case that still asks what it asked then, optional or not.
  const same = results.filter((result) => !Object.hasOwn(set.changed ?? {}, result.id));
  const passed = (list: readonly CaseResult[]): number => list.filter((result) => result.passed).length;
  return {
    id: set.id, kind: set.kind, total: counted.length, passed: passed(counted), comparable: { passed: passed(same), total: same.length },
    byRules: counted.filter((result) => result.decidedBy === 'rules').length, byModel: counted.filter((result) => result.decidedBy === 'model').length,
    ...(set.kind === 'grounding' ? { grounding: { checked: counted.filter((result) => result.grounding === 'checked').length, unchecked: counted.filter((result) => result.grounding !== 'checked').length } } : {}), results,
  };
}

/** Whether a result is good enough: the set's own threshold, and not below what was reached before on the same cases. */
export function shortfallOf(set: EvalSet, result: SetResult): string | undefined {
  if (result.total > 0 && result.passed / result.total < set.threshold) return `${result.passed} of ${result.total} is below the threshold of ${set.threshold}`;
  // For a customer a wrong passage is worse than none, so that no number of right ones makes up for it.
  if (result.told && result.told.wrong > 0) return `${result.told.wrong} questions would be answered from a wrong passage`;
  if (set.baseline && result.comparable.passed < set.baseline.passed) return `${result.comparable.passed} of ${result.comparable.total} is below the baseline of ${set.baseline.passed} of ${set.baseline.total}`;
  return undefined;
}
