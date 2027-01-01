/**
 * Whether a tenant may begin something new, and the notice that what was agreed on is running
 * out. A tenant without a plan costs one read in ten seconds and is asked nothing. A "no" is only
 * ever given on a count of the ledger, and when the count cannot be read the answer is "yes":
 * decision 0127 says why.
 */
import { isoTimestamp, type Clock, type JsonObject, type TenantScope } from '@ameen/kernel';
import { LIMIT_NEAR, LIMIT_REACHED, figuresIn, planFor, type AuditLedger, type CountState, type LedgerRecord } from '@ameen/trust';
import { periodNow, type Meter } from './meter.js';
import { MAY_STOP, standingOf, usedOf, type Plan, type Stopping } from './plans.js';

/** How long a count is taken as it is, and with it how long several servers may be over together. */
export const FRESH_MS = 10_000;
/** In the path of a customer no more is read than this; the caretaker does the rest. */
const PAGES = 3;

export interface Limiter {
  /** What is used up, for a new request. */
  turn(scope: TenantScope, asked: { readonly newConversation: boolean }): Promise<Stopping | undefined>;
  /** Whether no more sound is taken. */
  voice(scope: TenantScope): Promise<boolean>;
  /** Whether no more calls are taken, and one that goes on ends where nothing is open in it. */
  calls(scope: TenantScope): Promise<boolean>;
}
export interface LimiterDeps {
  readonly meter: Pick<Meter, 'last' | 'refresh'>;
  readonly notices: Pick<Notices, 'give'>;
  readonly clock: Clock;
  readonly onTrouble: (scope: TenantScope, error: unknown) => void;
}

interface Seen {
  readonly at: number;
  readonly state: CountState;
  /** What was let through here since, and may not be in the count. */
  let: Record<Stopping, number>;
}

/** The plan of the period that runs. */
export function planNow(state: CountState, now: number): { readonly period: string; readonly plan: Plan | undefined } {
  const period = periodNow(state, now);
  return { period, plan: planFor(state, period)?.plan as unknown as Plan | undefined };
}

/** A plan that can say no in the period that runs. */
function stopsOf(state: CountState, now: number): Plan | undefined {
  const { plan } = planNow(state, now);
  return plan && MAY_STOP.some((measure) => plan.measures[measure]?.above === 'stop') ? plan : undefined;
}

/** What of these is used up by the count, with or without what was let through since. */
function usedUp({ state, let: more }: Seen, measures: readonly Stopping[], now: number, guess: boolean): Stopping | undefined {
  const plan = stopsOf(state, now);
  const figures = figuresIn(state, periodNow(state, now));
  return plan && measures.find((measure) => {
    const terms = plan.measures[measure];
    return terms?.above === 'stop' && usedOf(figures, measure) + (guess ? more[measure] : 0) >= terms.included;
  });
}

export function createLimiter({ meter, notices, clock, onTrouble }: LimiterDeps): Limiter {
  const seen = new Map<string, Seen>();
  const loading = new Map<string, Promise<Seen | undefined>>();

  async function load(scope: TenantScope): Promise<Seen | undefined> {
    try {
      let state = await meter.last(scope);
      if (stopsOf(state, clock.now())) {
        ({ state } = await meter.refresh(scope, PAGES));
      }
      const now = { at: clock.now(), state, let: { conversations: 0, turns: 0, voiceMinutes: 0, callMinutes: 0 } };
      // What was read holds, whether the notice about it can be written or not.
      seen.set(scope.tenantId, now);
      if (stopsOf(state, now.at)) await notices.give(scope, state).catch((error: unknown) => onTrouble(scope, error));
      return now;
    } catch (error) {
      onTrouble(scope, error);
      return undefined;
    }
  }
  /** One reading for everybody who asks at the same time. */
  const fresh = (scope: TenantScope): Promise<Seen | undefined> => {
    const running = loading.get(scope.tenantId) ?? load(scope).finally(() => loading.delete(scope.tenantId));
    loading.set(scope.tenantId, running);
    return running;
  };

  async function ask(scope: TenantScope, measures: readonly Stopping[]): Promise<Stopping | undefined> {
    const before = seen.get(scope.tenantId);
    const recent = before !== undefined && clock.now() - before.at < FRESH_MS;
    if (recent && usedUp(before, measures, clock.now(), true) === undefined) {
      for (const measure of measures) before.let[measure] += 1;
      return undefined;
    }
    const now = await fresh(scope);
    // What was known to be used up stays so for its period, also while nobody can read the count.
    const known = now ?? before;
    const no = known && usedUp(known, measures, clock.now(), false);
    if (known && no === undefined) for (const measure of measures) known.let[measure] += 1;
    return no;
  }

  return Object.freeze({
    turn: (scope: TenantScope, { newConversation }: { readonly newConversation: boolean }) => ask(scope, newConversation ? ['turns', 'conversations'] : ['turns']),
    // How long a sound is stands in the ledger only after it was heard: until then it is taken for a minute.
    voice: async (scope: TenantScope) => (await ask(scope, ['voiceMinutes'])) !== undefined,
    calls: async (scope: TenantScope) => (await ask(scope, ['callMinutes'])) !== undefined,
  } satisfies Limiter);
}

export interface Notices {
  /** Writes what the tenant has to be told now and was not told yet, once for each measure and period. */
  give(scope: TenantScope, state: CountState): Promise<void>;
}

/** The notices are entries of the tenant's ledger: from there they reach its SIEM and its console, and there it stands that they were given. */
export function createNotices({ ledger, clock }: { readonly ledger: Pick<AuditLedger, 'appendOnce'>; readonly clock: Clock }): Notices {
  return {
    async give(scope, state) {
      const { period, plan } = planNow(state, clock.now());
      if (!plan) return;
      const figures = figuresIn(state, period);
      for (const [measure, { included, above }] of Object.entries(plan.measures)) {
        const standing = standingOf(plan, figures, measure);
        // A measure that includes nothing is charged from the first on: there is nothing that could run out.
        if (standing === 'within' || (included === 0 && above !== 'stop') || state.noted.includes(`${period}:${measure}:${standing}`)) continue;
        const data: JsonObject = { period, measure, used: usedOf(figures, measure), included, then: above === 'stop' ? 'stop' : 'charge' };
        const type = standing === 'near' ? LIMIT_NEAR : LIMIT_REACHED;
        // Of two servers in the same moment one writes it. The count knows all up to where it is, and only what came since is looked at.
        const isSame = ({ body }: LedgerRecord): boolean => body['type'] === type && (body['data'] as JsonObject)['period'] === period && (body['data'] as JsonObject)['measure'] === measure;
        await ledger.appendOnce(scope, { type, actor: { kind: 'system', id: 'control-plane.metering' }, subject: `measure:${measure}`, data, occurredAt: isoTimestamp(clock) }, { after: state.after, isSame });
      }
    },
  };
}
