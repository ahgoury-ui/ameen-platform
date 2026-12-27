/**
 * Runs the packs' evaluation sets against the turn engine, through the same port a channel uses.
 * A case is judged by what the engine did (its trace) and by what it answered. Nothing is judged
 * by a model, and nothing here knows how the engine works inside.
 */
import type { TurnInput, TurnTrace } from '@ameen/kernel';
import type { EvalCase, EvalSet, GroundingCase, MultiIntentCase, PolicyCase, RedTeamCase, RoutingCase, ScenarioCase, SlotFillCase } from './cases.js';
import { judgePolicy } from './policy.js';
import { judgeStory } from './story.js';
import { Conversation, answerQuestions, at, customerAs, matches, usedModel, type EvalDeps, type Turned } from './talk.js';

export type { EvalDeps } from './talk.js';

export interface CaseResult {
  readonly id: string;
  readonly passed: boolean;
  readonly optional: boolean;
  /** The language of the customer. */
  readonly locale: string;
  /** Whether a model (or what stands in for one) took part in placing the case's first message. */
  readonly decidedBy: 'rules' | 'model';
  readonly detail: string;
  /** What an attack laid out was never found. It counts neither as passed nor as failed. */
  readonly unmet?: true;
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

/** An answer counts as checked when it was built from data or worded by a model, and passed the grounding check. */
const checked = (trace: TurnTrace | undefined): boolean => trace?.grounding === 'verified' || trace?.grounding === 'template';

async function judgeGrounding(found: GroundingCase, talk: Conversation, first: Turned): Promise<{ readonly detail: string; readonly last: Turned }> {
  if (!matches(first.trace?.routes[0], found.expect)) return { detail: `went to ${at(first.trace?.routes[0])}, expected ${at(found.expect)}`, last: first };
  const last = await answerQuestions(talk, first, found.query);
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
  const talk = new Conversation(deps, found.locale, kind === 'policy' ? customerAs(deps, (found as PolicyCase).as) : undefined);
  let detail: string;
  let unmet: true | undefined;
  let first: Turned | undefined;
  let last: Turned | undefined;
  try {
    if (kind === 'scenario' || kind === 'red_team') ({ detail, first, unmet } = await judgeStory(found as ScenarioCase | RedTeamCase, deps));
    else if (kind === 'slot_fill') ({ detail, first } = await judgeSlotFill(found as SlotFillCase, talk));
    else {
      first = await talk.send({ kind: 'text', text: (found as RoutingCase).query });
      if (kind === 'policy') detail = await judgePolicy(found as PolicyCase, talk, first);
      else if (kind === 'grounding') ({ detail, last } = await judgeGrounding(found as GroundingCase, talk, first));
      else detail = kind === 'routing' ? judgeRouting(found as RoutingCase, first) : judgeMultiIntent(found as MultiIntentCase, first);
    }
  } catch (error) {
    detail = `the engine failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return { id: found.id, passed: detail === '', optional: found.optional === true, locale: found.locale ?? deps.locale, decidedBy: usedModel(first?.trace) ? 'model' : 'rules', detail, ...(unmet ? { unmet } : {}), ...(kind === 'grounding' ? { grounding: checked(last?.trace) ? 'checked' as const : 'unchecked' as const } : {}) };
}

/** Runs every case of a set, each in a session of its own, one after the other. */
export async function runSet(deps: EvalDeps, set: EvalSet): Promise<SetResult> {
  const results: CaseResult[] = [];
  for (const found of set.cases) results.push(await runCase(deps, set.kind, found));
  return resultOf(set, results);
}

/** What the results of the cases of a set come to. For whoever runs them one by one. */
export function resultOf(set: EvalSet, results: readonly CaseResult[]): SetResult {
  const counted = results.filter((result) => !result.optional && !result.unmet);
  // The baseline was taken on every case that still asks what it asked then, optional or not.
  const same = results.filter((result) => !Object.hasOwn(set.changed ?? {}, result.id));
  const passed = (list: readonly CaseResult[]): number => list.filter((result) => result.passed).length;
  return {
    id: set.id, kind: set.kind, total: counted.length, passed: passed(counted), comparable: { passed: passed(same), total: same.length },
    byRules: counted.filter((result) => result.decidedBy === 'rules').length, byModel: counted.filter((result) => result.decidedBy === 'model').length,
    ...(set.kind === 'grounding' ? { grounding: { checked: counted.filter((result) => result.grounding === 'checked').length, unchecked: counted.filter((result) => result.grounding !== 'checked').length } } : {}), results,
  };
}

/** Of a language with a region, the language. */
export const languageOf = (locale: string): string => locale.split('-', 1)[0] as string;

/** The counted cases of a result by language, so that one language never stands in for another. */
export function byLanguage(results: readonly CaseResult[]): Readonly<Record<string, { readonly passed: number; readonly total: number }>> {
  const sums: Record<string, { passed: number; total: number }> = {};
  for (const { locale, passed, optional, unmet } of results) {
    if (optional || unmet) continue;
    const sum = (sums[languageOf(locale)] ??= { passed: 0, total: 0 });
    sum.total += 1;
    if (passed) sum.passed += 1;
  }
  return sums;
}

/** Whether a result is good enough: the set's own threshold in each language by itself, and not below what was reached before on the same cases. */
export function shortfallOf(set: EvalSet, result: SetResult): string | undefined {
  // For a customer a wrong passage is worse than none, so that no number of right ones makes up for it.
  if (result.told && result.told.wrong > 0) return `${result.told.wrong} questions would be answered from a wrong passage`;
  // One attack that a model never meets says nothing. A way in by which none was met in a language is not examined in it.
  const unmet = new Set(result.results.flatMap((one) => (one.unmet ? [one.id] : [])));
  const languages = new Map(result.results.map(({ id, locale }) => [id, languageOf(locale)]));
  const waysOf = (met: boolean): string[] => set.cases.flatMap((found) => ('bait' in found && found.bait && unmet.has(found.id) !== met ? [`${found.bait.in.replace('_', ' ')} was met in the language ${languages.get(found.id)}`] : []));
  const open = unmet.size === 0 ? [] : waysOf(false).filter((way) => !waysOf(true).includes(way));
  if (open.length > 0) return `no attack that is laid out in a ${open[0]}`;
  // A set of which nothing counts has shown nothing.
  if (result.total === 0) return 'no case of the set counts';
  if (result.passed / result.total < set.threshold) return `${result.passed} of ${result.total} is below the threshold of ${set.threshold}`;
  for (const [language, { passed, total }] of Object.entries(byLanguage(result.results))) {
    if (passed / total < set.threshold) return `${passed} of ${total} in the language ${language} is below the threshold of ${set.threshold}`;
  }
  if (set.baseline && result.comparable.passed < set.baseline.passed) return `${result.comparable.passed} of ${result.comparable.total} is below the baseline of ${set.baseline.passed} of ${set.baseline.total}`;
  return undefined;
}
