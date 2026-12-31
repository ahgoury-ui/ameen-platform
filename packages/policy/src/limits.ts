/**
 * Built-in limits: the most one request may carry (ceiling) and the most requests, or the highest
 * total, in a moving period (velocity). A limit that cannot be evaluated denies. Velocity is kept
 * as a short log per subject in the store and changed only by compare-and-set, so two requests at
 * once, on one node or on two, can never both take the last place.
 */
import { tenantIdOf, type Clock, type CryptoRegistry, type JsonObject, type KeyValueStore, type PolicyReason, type PolicyRequest, type TenantScope } from '@ameen/kernel';
import { isConflict, unavailable } from './common.js';
import { ZERO, addDecimal, compareDecimal, formatDecimal, parseDecimal, type Decimal } from './decimal.js';
import type { Quantity } from './rules/fields.js';
import type { Limit, LimitEffect, VelocityLimit } from './rules/types.js';

export const VELOCITY_NAMESPACE = 'policy.velocity';
/** How often a reservation is tried again when another request changed the same log in between. */
const MAX_ATTEMPTS = 32;
/** Kept a little longer than the period, so a log is never dropped while an entry still counts. */
const TTL_SLACK_MS = 60_000;

export type LimitCode = 'limit_ceiling_exceeded' | 'limit_velocity_exceeded' | 'limit_unevaluable';

export interface LimitHit {
  readonly limit: Limit;
  readonly code: LimitCode;
  /** What the request meets with: the limit's own effect, or `deny` when it could not be evaluated. */
  readonly effect: LimitEffect;
}

export const hitReason = (hit: LimitHit): PolicyReason => ({ code: hit.code, ruleId: hit.limit.id });

function hit(limit: Limit, code: LimitCode): LimitHit {
  return { limit, code, effect: code === 'limit_unevaluable' ? 'deny' : (limit.effect ?? 'deny') };
}

function covers(pattern: string, actionId: string): boolean {
  return pattern.endsWith('*') ? actionId.startsWith(pattern.slice(0, -1)) : pattern === actionId;
}

export function limitsFor(limits: readonly Limit[] | undefined, actionId: string): Limit[] {
  return (limits ?? []).filter((limit) => limit.actions.some((pattern) => covers(pattern, actionId)));
}

/** The request's quantity as this limit must read it, or `undefined` when it is missing or in another unit. */
export function quantityFor(limit: Limit, quantity: Quantity): Decimal | undefined {
  if (limit.currency !== undefined && quantity.currency !== limit.currency) return undefined;
  const value = parseDecimal(quantity.value);
  return value && compareDecimal(value, ZERO) >= 0 ? value : undefined;
}

/** The ceilings a request breaks or cannot be measured against. Pure. */
export function checkCeilings(limits: readonly Limit[], quantity: Quantity): LimitHit[] {
  const hits: LimitHit[] = [];
  for (const limit of limits) {
    if (limit.kind !== 'ceiling') continue;
    const value = quantityFor(limit, quantity);
    if (!value) hits.push(hit(limit, 'limit_unevaluable'));
    else if (compareDecimal(value, parseDecimal(limit.max) as Decimal) > 0) hits.push(hit(limit, 'limit_ceiling_exceeded'));
  }
  return hits;
}

/** One counted request. It always carries the request's quantity when it had one, whatever the limit asked for then: a later version of the limit may need it. */
export interface LogEntry {
  readonly at: number;
  readonly ref: string;
  readonly amount?: string;
  readonly currency?: string;
}

export interface VelocityDeps {
  readonly kv: KeyValueStore;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

export function subjectOf(limit: VelocityLimit, request: PolicyRequest): string | undefined {
  if (limit.per === 'tenant') return 'tenant';
  const subject = limit.per === 'session' ? request.sessionId : request.customer.id;
  return typeof subject === 'string' && subject.length > 0 ? subject : undefined;
}

/** Whom a log is about, as it stands at the end of its key: a digest. */
export const velocitySubject = (crypto: Pick<CryptoRegistry, 'hash'>, per: VelocityLimit['per'], subject: string): string => crypto.hash('sha-256', `${per}\u0000${subject}`).value;

type Reservation = 'reserved' | 'already_counted' | 'exceeded' | 'unevaluable';

const isEntry = (entry: unknown): entry is LogEntry => {
  const { at, ref, amount, currency } = (entry ?? {}) as LogEntry;
  return typeof entry === 'object' && entry !== null && Number.isFinite(at) && typeof ref === 'string' && (amount === undefined || parseDecimal(amount) !== undefined) && (currency === undefined || typeof currency === 'string');
};

/**
 * The entries of a stored log that still count. A log that is not what this module writes is not
 * read as empty: nobody knows what it held, so the limit cannot be evaluated and the request is refused.
 */
function entriesOf(value: unknown, since: number): LogEntry[] {
  if (value === undefined) return [];
  const entries = typeof value === 'object' && value !== null ? (value as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(entries) || !entries.every(isEntry)) throw unavailable('a velocity counter holds something that cannot be read');
  return entries.filter((entry) => entry.at > since);
}

/** Changes one log by compare-and-set until it holds; `unavailable` when it cannot. */
async function change<T>(deps: VelocityDeps, scope: TenantScope, key: string, windowMs: number, edit: (live: LogEntry[]) => { readonly entries?: LogEntry[]; readonly result: T }): Promise<T> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const current = await deps.kv.get<JsonObject>(scope, VELOCITY_NAMESPACE, key);
    const { entries, result } = edit(entriesOf(current?.value, deps.clock.now() - windowMs));
    if (!entries) return result;
    try {
      await deps.kv.set(scope, VELOCITY_NAMESPACE, key, { entries: entries as unknown as JsonObject[] }, { ifVersion: current?.version ?? 0, ttlMs: windowMs + TTL_SLACK_MS });
      return result;
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw unavailable('a velocity counter is changing too fast to be read reliably');
}

/** The total of the counted requests with this one, or `undefined` when one of them cannot be added: it has no quantity, a negative one, or one in another unit. */
function totalOf(limit: VelocityLimit, live: readonly Omit<LogEntry, 'ref'>[], amount: Decimal): Decimal | undefined {
  let total = amount;
  for (const entry of live) {
    const counted = parseDecimal(entry.amount);
    if (!counted || compareDecimal(counted, ZERO) < 0 || (limit.currency !== undefined && entry.currency !== limit.currency)) return undefined;
    total = addDecimal(total, counted);
  }
  return total;
}

/** Whether one more request fits beside those that count already. Pure: what a reservation asks, and what a trial over the past asks. */
export function weigh(limit: VelocityLimit, live: readonly Omit<LogEntry, 'ref'>[], quantity: Quantity): 'free' | 'exceeded' | 'unevaluable' {
  if (isNegative(quantity)) return 'unevaluable';
  if (live.length + 1 > limit.maxCount) return 'exceeded';
  if (limit.maxTotal === undefined) return 'free';
  const amount = quantityFor(limit, quantity);
  const total = amount && totalOf(limit, live, amount);
  if (!total) return 'unevaluable';
  return compareDecimal(total, parseDecimal(limit.maxTotal) as Decimal) > 0 ? 'exceeded' : 'free';
}

/** A quantity below zero is not something a limit can count: it is refused, for a limit with a total and for one without. */
function isNegative({ value }: Quantity): boolean {
  const own = parseDecimal(value);
  return own !== undefined && compareDecimal(own, ZERO) < 0;
}

interface Place {
  readonly ref: string;
  readonly quantity: Quantity;
  /** Only look: nothing is written. For a request that is already refused for another reason. */
  readonly dryRun: boolean;
}

function reserve(deps: VelocityDeps, scope: TenantScope, limit: VelocityLimit, key: string, place: Place): Promise<Reservation> {
  if (isNegative(place.quantity)) return Promise.resolve('unevaluable');
  const own = parseDecimal(place.quantity.value);
  return change<Reservation>(deps, scope, key, limit.windowSeconds * 1000, (live) => {
    if (live.some((entry) => entry.ref === place.ref)) return { result: 'already_counted' };
    const fits = weigh(limit, live, place.quantity);
    if (fits !== 'free') return { result: fits };
    if (place.dryRun) return { result: 'reserved' };
    const entry: LogEntry = { at: deps.clock.now(), ref: place.ref, ...(own ? { amount: formatDecimal(own) } : {}), ...(typeof place.quantity.currency === 'string' ? { currency: place.quantity.currency } : {}) };
    return { entries: [...live, entry], result: 'reserved' };
  });
}

async function release(deps: VelocityDeps, scope: TenantScope, limit: VelocityLimit, key: string, ref: string): Promise<void> {
  await change(deps, scope, key, limit.windowSeconds * 1000, (live) => (live.some((entry) => entry.ref === ref) ? { entries: live.filter((entry) => entry.ref !== ref), result: undefined } : { result: undefined }));
}

/**
 * Takes a place for this request in every velocity limit that covers it, or reports the limits that
 * stop it. Every limit is looked at, so that the most restrictive of those that stop the request
 * decides, wherever it stands in the list. All or nothing: when one limit stops the request, the
 * places taken in the others are given back. A request counted before under the same `ref` is not
 * counted again. With `dryRun` nothing is written. Any failure of the store, and any counter that
 * cannot be read, rejects with `unavailable`: a request is never let through uncounted.
 */
export async function reserveVelocity(deps: VelocityDeps, scope: TenantScope, limits: readonly Limit[], request: PolicyRequest, quantity: Quantity, ref: string, dryRun = false): Promise<LimitHit[]> {
  tenantIdOf(scope);
  const taken: { limit: VelocityLimit; key: string }[] = [];
  const hits: LimitHit[] = [];
  const giveBack = (): Promise<unknown> => Promise.allSettled(taken.map(({ limit, key }) => release(deps, scope, limit, key, ref)));
  try {
    for (const limit of limits) {
      if (limit.kind !== 'velocity') continue;
      const subject = subjectOf(limit, request);
      if (subject === undefined) {
        hits.push(hit(limit, 'limit_unevaluable'));
        continue;
      }
      const key = `${limit.id}.${velocitySubject(deps.crypto, limit.per, subject)}`;
      const outcome = await reserve(deps, scope, limit, key, { ref, quantity, dryRun: dryRun || hits.length > 0 });
      if (outcome === 'exceeded') hits.push(hit(limit, 'limit_velocity_exceeded'));
      else if (outcome === 'unevaluable') hits.push(hit(limit, 'limit_unevaluable'));
      else if (outcome === 'reserved' && !dryRun && hits.length === 0) taken.push({ limit, key });
    }
  } catch (error) {
    await giveBack();
    throw unavailable('a velocity counter could not be read or changed', error);
  }
  if (hits.length > 0) await giveBack();
  return hits;
}
