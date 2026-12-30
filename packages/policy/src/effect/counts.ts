/**
 * The limits over the past, counted in memory: the counters of the store are neither read nor
 * written. A request of which it is not known whether it took a place is counted as "perhaps". The
 * real weighing is asked without these and with them; only when every way ends the same is it known.
 */
import { canonicalJson } from '@ameen/kernel';
import { checkCeilings, limitsFor, subjectOf, weigh, type LimitHit, type LogEntry } from '../limits.js';
import type { Quantity } from '../rules/fields.js';
import type { LoadedRuleSet } from '../rules/load.js';
import type { Limit, LimitEffect, VelocityLimit } from '../rules/types.js';
import type { PastRequest, Reading } from './past.js';

interface Counted extends Omit<LogEntry, 'ref'> {
  /** It took a place. Otherwise: perhaps. */
  readonly sure: boolean;
  /** Under the other rule set it may stand otherwise. */
  readonly split: boolean;
}
export type Place = 'taken' | 'not_taken' | 'perhaps';

export type LimitAnswer = { readonly at: 'free' } | { readonly at: 'stopped'; readonly hits: readonly LimitHit[] } | { readonly at: 'unknown' };

/** The whole history is known from here on; before it there may have been any number of requests. */
export interface Span {
  readonly completeSince: number;
  /** Whether both rule sets answer the same whatever is asked, so that what was before cannot stand otherwise under one of them. */
  readonly alike: boolean;
}

const NOWHERE = 'everybody';

/** The effects a limit may have on a request; `undefined` in it: none. */
type Possible = ReadonlySet<LimitEffect | undefined>;

export class Counts {
  readonly #limits: readonly Limit[];
  readonly #loaded: LoadedRuleSet;
  readonly #span: Span;
  /** By limit and subject, oldest first. */
  readonly #logs = new Map<string, Counted[]>();

  constructor(loaded: LoadedRuleSet, span: Span) {
    this.#loaded = loaded;
    this.#limits = loaded.content.limits ?? [];
    this.#span = span;
  }

  /** What the limits of this set are for an action, to compare them with those of another. */
  covering(actionId: string): string {
    const limits = limitsFor(this.#limits, actionId);
    return canonicalJson([limits, limits.length > 0 ? (this.#loaded.content.amount ?? null) : null] as never);
  }

  /** Whom a limit counts this request for. A request without facts may be of somebody who cannot be named. */
  #subject(limit: VelocityLimit, past: PastRequest, reading: Reading): string | 'unknown' | undefined {
    if (past.facts || limit.per === 'tenant') return subjectOf(limit, reading.request);
    return (limit.per === 'session' ? past.session : past.customer) ?? 'unknown';
  }

  #live(limit: VelocityLimit, subject: string, at: number): Counted[] {
    const since = at - limit.windowSeconds * 1000;
    return [subject, NOWHERE].flatMap((one) => {
      const key = `${limit.id}\u0000${one}`;
      const live = (this.#logs.get(key) ?? []).filter((entry) => entry.at > since);
      if (live.length > 0) this.#logs.set(key, live);
      else this.#logs.delete(key);
      return live;
    });
  }

  #possible(limit: VelocityLimit, past: PastRequest, reading: Reading): { readonly effects: Possible; readonly split: boolean } {
    const subject = this.#subject(limit, past, reading);
    const stop = limit.effect ?? 'deny';
    // Nobody to count for: the limit cannot be evaluated, and denies.
    if (subject === undefined) return { effects: new Set(['deny']), split: false };
    if (subject === 'unknown') return { effects: new Set([undefined, stop, 'deny']), split: true };
    const live = this.#live(limit, subject, reading.at);
    const sure = live.filter((entry) => entry.sure);
    const before = reading.at - limit.windowSeconds * 1000 < this.#span.completeSince;
    const quantity: Quantity = reading.quantity ?? {};
    const effects = new Set<LimitEffect | undefined>();
    const add = (result: ReturnType<typeof weigh>): unknown => effects.add(result === 'free' ? undefined : result === 'exceeded' ? stop : 'deny');
    add(weigh(limit, sure, quantity));
    add(weigh(limit, live, quantity));
    const full = sure.length + 1 > limit.maxCount;
    if (!full && before) effects.add(stop);
    // What cannot be added up stops a limit with a total in another way than one that is passed.
    const vague = before || reading.quantity === undefined || live.some((entry) => !entry.sure && weigh({ ...limit, maxCount: 2 }, [entry], { value: '0', ...(limit.currency === undefined ? {} : { currency: limit.currency }) }) === 'unevaluable');
    if (!full && vague && limit.maxTotal !== undefined) for (const one of [undefined, stop, 'deny'] as const) effects.add(one);
    // A quantity below zero denies under every velocity limit, and nobody knows whether it was one.
    if (reading.quantity === undefined) effects.add('deny');
    return { effects, split: live.some((entry) => entry.split) || (before && !this.#span.alike) };
  }

  /** What the limits answer, and whether what they rest on is the same under both rule sets. */
  ask(past: PastRequest, reading: Reading): { readonly answer: LimitAnswer; readonly split: boolean } {
    const limits = limitsFor(this.#limits, past.action.id);
    const ceilings = limits.filter(({ kind }) => kind === 'ceiling');
    const hits: LimitHit[] = reading.quantity === undefined ? [] : checkCeilings(ceilings, reading.quantity);
    let unknown = reading.quantity === undefined && ceilings.length > 0;
    let split = false;
    for (const limit of limits) {
      if (limit.kind !== 'velocity') continue;
      const one = this.#possible(limit, past, reading);
      split ||= one.split;
      const [effect] = one.effects;
      if (one.effects.size > 1) unknown = true;
      else if (effect !== undefined) hits.push({ limit, code: 'limit_velocity_exceeded', effect });
    }
    // One that denies decides, whatever the others would have said.
    if (hits.some(({ effect }) => effect === 'deny')) return { answer: { at: 'stopped', hits }, split };
    return { answer: unknown ? { at: 'unknown' } : hits.length > 0 ? { at: 'stopped', hits } : { at: 'free' }, split };
  }

  note(past: PastRequest, reading: Reading, place: Place, split: boolean): void {
    if (place === 'not_taken') return;
    const { value, currency } = reading.quantity ?? {};
    for (const limit of limitsFor(this.#limits, past.action.id)) {
      if (limit.kind !== 'velocity') continue;
      const subject = this.#subject(limit, past, reading);
      if (subject === undefined) continue;
      const key = `${limit.id}\u0000${subject === 'unknown' ? NOWHERE : subject}`;
      const log = this.#logs.get(key) ?? [];
      log.push({ at: reading.at, sure: place === 'taken' && subject !== 'unknown', split, ...(value === undefined ? {} : { amount: String(value) }), ...(currency === undefined ? {} : { currency }) });
      this.#logs.set(key, log);
    }
  }
}
