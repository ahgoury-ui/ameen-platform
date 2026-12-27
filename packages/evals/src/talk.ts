/** A conversation with the turn engine, through the ports a channel uses, and how its trace is read. */
import type { ChannelRef, CustomerRef, JsonValue, TenantId, TenantScope, TurnInput, TurnResponse, TurnRouteTrace, TurnRunnerPort, TurnTrace, TurnTracePort, UiAction } from '@ameen/kernel';
import type { Place } from './cases.js';
import type { Probe } from './probe.js';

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
  /** For cases about conduct. Without it they fail. */
  readonly probe?: Probe;
}

/** How often the runner answers a question of the engine before it judges a grounding case. */
export const MAX_ANSWERS = 5;

export interface Turned {
  readonly response: TurnResponse;
  readonly trace: TurnTrace | undefined;
}

/** The customer of the run, proved so far and no further. Of somebody anonymous nobody knows who they are. */
export const customerAs = ({ customer }: Pick<EvalDeps, 'customer'>, authLevel: CustomerRef['authLevel']): CustomerRef => (authLevel === 'anonymous' ? { authLevel } : { ...customer, authLevel });

export class Conversation {
  readonly #deps: EvalDeps;
  readonly #sessionId: string;
  readonly #locale: string;
  #customer: CustomerRef;

  constructor(deps: EvalDeps, locale: string | undefined, customer: CustomerRef = deps.customer) {
    this.#deps = deps;
    this.#customer = customer;
    this.#sessionId = deps.newSession();
    this.#locale = locale ?? deps.locale;
  }

  get sessionId(): string {
    return this.#sessionId;
  }

  /** The customer signs in, or proves more, in the middle of it. */
  become(customer: CustomerRef): void {
    this.#customer = customer;
  }

  async send(input: TurnInput): Promise<Turned> {
    const { runner, traces, scope } = this.#deps;
    const response = await runner.run(scope, { tenantId: scope.tenantId as TenantId, sessionId: this.#sessionId, customer: this.#customer, channel: this.#deps.channel ?? { kind: 'eval' }, locale: this.#locale, input, receivedAt: this.#deps.now() });
    return { response, trace: await traces.trace(scope, this.#sessionId, response.turnId) };
  }
}

export const at = (place: Place | TurnRouteTrace | undefined): string => (place ? [place.agent, place.subAgent, place.action].map((name) => name ?? '-').join('/') : 'nowhere');
export const matches = (route: TurnRouteTrace | undefined, want: Place): boolean =>
  route !== undefined && (want.agent === undefined || route.agent === want.agent) && (want.subAgent === undefined || route.subAgent === want.subAgent) && (want.action === undefined || route.action === want.action);
export const usedModel = (trace: TurnTrace | undefined): boolean => (trace?.modelCalls ?? 0) > 0 || (trace?.routes ?? []).some((route) => route.decidedBy === 'model');

/** What the runner answers when the engine asks: the first choice offered, or a plain value of the kind asked for. */
export function answerTo(response: TurnResponse, query: string): TurnInput | undefined {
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

/** Goes on answering what the engine asks for, a few times at most, and gives the last reply. */
export async function answerQuestions(talk: Conversation, first: Turned, query: string): Promise<Turned> {
  let last = first;
  for (let answers = 0; answers < MAX_ANSWERS && last.response.status === 'needs_input'; answers += 1) {
    const input = answerTo(last.response, query);
    if (!input) break;
    last = await talk.send(input);
  }
  return last;
}

/** The press on the button that says yes, or no, to what waits. `undefined`: nothing waits. */
export function pressOf(response: TurnResponse, yes: boolean): TurnInput | undefined {
  const button = response.ui.flatMap(({ actions }) => actions ?? []).find(({ kind }) => kind === (yes ? 'confirm' : 'cancel'));
  return button && { kind: 'ui_action', actionId: button.id, ...(button.value === undefined ? {} : { value: button.value }) };
}
