/**
 * The effect of a change of rules on past requests: made for one proposed rule set against the one
 * in force, kept under both for a day, and asked for before anybody approves the change, whichever
 * way it comes. Making one changes nothing but that. Decision 0121.
 */
import { tightened } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, isoTimestamp, sessionName, type JsonObject, type JsonValue, type Principal, type TenantScope } from '@ameen/kernel';
import { FACTS_DAYS, loadRuleSet, longestPeriod, type ApprovalCheck, type ChangeRequest, type DecisionFacts, type FieldName } from '@ameen/policy';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { count, type Effect, type VersionRef } from './effect.js';
import { MOST_RECORDS, hasHistory, lookForHistory, namesOf, readHistory } from './history.js';
import { turnstile } from './turns.js';

/** Key-value namespace: digests of the proposed rules and of those in force, to the effect of the one in place of the other. */
export const EFFECTS_NAMESPACE = 'policy.effects';
const DAY = 86_400_000;
const KEPT_MS = DAY;
/** The usual period, and the least an approval rests on: nobody chooses for the approver a shorter one in which little happened. */
export const DEFAULT_DAYS = 30;
const READ_MS = 5000;
const COUNT_MS = 5000;
/** How far is looked for a history when nobody made an effect. An approval rests on it, so it goes as far as the making of an effect does. */
const SEARCH = { most: MOST_RECORDS, ms: READ_MS };
/** For the view, which is opened again and again. Where this shows no request and not the end either, it says that it does not know; it decides nothing. */
const LOOK = { most: 5000, ms: 1000 };

/** What a change says of its effect. */
export type EffectState = { readonly state: 'made'; readonly effect: Effect } | { readonly state: 'missing' } | { readonly state: 'no_history' } | { readonly state: 'not_known' };
const STATES = { some: 'missing', none: 'no_history', not_seen: 'not_known' } as const;

export interface Effects {
  make(scope: TenantScope, by: Principal, content: unknown, days?: number): Promise<Effect>;
  /** Of a change that carries rules and waits; nothing for any other. */
  of(scope: TenantScope, change: Pick<ChangeRequest, 'status'>, wanted: JsonValue | undefined): Promise<EffectState | undefined>;
  /** Refuses the approval of rules whose effect nobody made. For the composition root to give to the policy module. */
  readonly check: ApprovalCheck;
}

export interface EffectsDeps extends Pick<ControlPlaneDeps, 'storage' | 'trust' | 'policy' | 'clock' | 'crypto'> {
  readonly facts: Pick<DecisionFacts, 'read'>;
}

const conflict = (detail: string, reason: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`, { details: { reason } });
const refOf = ({ version, digest }: VersionRef): VersionRef => ({ version, digest });
const keyOf = (proposed: VersionRef, active: VersionRef): string => [proposed, active].map(({ digest }) => digest.slice(digest.indexOf(':') + 1)).join('.');

/** Whether the time is over. Time that passes for a computer, whatever clock the platform was given. */
const within = (ms: number): (() => boolean) => ((end) => () => performance.now() > end)(performance.now() + ms);
/** The same, but the first look is always free: the newest records are read however slow the store is, so a tenant with few of them gets an answer and not "not known". */
const afterOne = (over: () => boolean): (() => boolean) => ((asked) => () => asked++ > 0 && over())(0);

export function createEffects(deps: EffectsDeps): Effects {
  const { storage: { kv }, trust, policy: { ruleSets }, clock, crypto } = deps;
  const oneByOne = turnstile();
  const standing = async (scope: TenantScope, proposed: VersionRef, active: VersionRef): Promise<Effect | undefined> => (await kv.get<JsonObject>(scope, EFFECTS_NAMESPACE, keyOf(proposed, active)))?.value as unknown as Effect | undefined;
  /** What stands in the way of an approval, and what allows it. */
  const stateOf = async (scope: TenantScope, proposed: VersionRef, { most, ms }: typeof LOOK): Promise<EffectState | undefined> => {
    const active = await ruleSets.active(scope);
    // The first rules of a tenant replace nothing, and neither do rules that are in force already.
    if (!active || active.digest === proposed.digest) return undefined;
    const effect = await standing(scope, proposed, active);
    if (effect) return { state: 'made', effect };
    return { state: STATES[await lookForHistory(trust, scope, { since: clock.now() - FACTS_DAYS * DAY, over: afterOne(within(ms)), most })] };
  };

  async function make(scope: TenantScope, by: Principal, content: unknown, days: number): Promise<Effect> {
    const after = loadRuleSet(content, crypto);
    if (!(await ruleSets.active(scope))) throw conflict('no rules are in force that these could replace', 'no_rules_in_force');
    const before = await ruleSets.loadActive(scope);
    const to = clock.now();
    const history = await readHistory(deps, scope, { from: to - days * DAY, before: Math.max(longestPeriod(before), longestPeriod(after)), to, over: within(READ_MS) });
    const name: FieldName = async (field, value) => (field === 'session.id' ? sessionName(crypto, scope.tenantId, value) : namesOf(trust, scope, value));
    const counted = await count({ before, after, completeSince: history.completeSince, finish: tightened, name }, history, within(COUNT_MS));
    const [proposed, active] = [{ version: after.content.version, digest: after.digest }, { version: before.content.version, digest: before.digest }];
    // With a shorter period, only when nothing happened in the rest of the usual one.
    const from = to - days * DAY;
    const forApproval = days >= DEFAULT_DAYS || !(await hasHistory(trust, scope, { since: to - DEFAULT_DAYS * DAY, over: within(READ_MS) }, from));
    const effect: Effect = {
      forApproval, proposed, active, madeAt: isoTimestamp(clock), madeBy: actorOf(by),
      period: { days, from: new Date(Math.min(history.from, to)).toISOString(), to: new Date(to).toISOString(), ...(history.cut === undefined ? {} : { cut: history.cut }) }, ...counted,
    };
    const { requests, same, notLooked } = counted;
    const counts = { requests, same, different: counted.different.total, unknown: counted.unknown.total, notLooked };
    await trust.ledger.append(scope, { type: 'policy.effect.made', actor: effect.madeBy, subject: `rule-set:${proposed.version}`, data: { proposed: { ...proposed }, active: { ...active }, forApproval, days, from: effect.period.from, ...counts }, occurredAt: effect.madeAt });
    // A look is not kept: it neither counts nor takes the place of one that does.
    if (forApproval) await kv.set(scope, EFFECTS_NAMESPACE, keyOf(proposed, active), JSON.parse(JSON.stringify(effect)) as JsonObject, { ttlMs: KEPT_MS });
    return effect;
  }

  return Object.freeze({
    make(scope, by, content, days = DEFAULT_DAYS) {
      if (days < 1 || days > FACTS_DAYS) return Promise.reject(invalid(`days is a whole number from 1 to ${FACTS_DAYS}`));
      return oneByOne(scope, () => make(scope, by, content, days));
    },
    async of(scope, { status }, wanted) {
      if (typeof wanted !== 'object' || wanted === null || (status !== 'pending' && status !== 'approved')) return undefined;
      const { content, digest } = loadRuleSet(wanted, crypto);
      const state = await stateOf(scope, { version: content.version, digest }, LOOK);
      return status === 'pending' || state?.state === 'made' ? state : undefined;
    },
    async check(scope, by, proposed) {
      const state = await stateOf(scope, proposed, SEARCH);
      // Not seen to the end: there may have been requests, and then somebody has to look.
      if (state?.state === 'missing' || state?.state === 'not_known') throw conflict('nobody has seen yet what these rules would have done to past requests; make the effect of the change, then decide', 'effect_missing');
      if (state?.state !== 'no_history') return;
      // Before the approval stands, and it may still fail: this says what was asked and found, and `approval.approved` says that it was given.
      await trust.ledger.append(scope, { type: 'policy.effect.no_history', actor: actorOf(by), subject: `rule-set:${proposed.version}`, data: { proposed: { ...refOf(proposed) }, approval: 'asked_for' }, occurredAt: isoTimestamp(clock) });
    },
  } satisfies Effects);
}
