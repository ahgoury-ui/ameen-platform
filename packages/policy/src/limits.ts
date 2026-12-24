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
function quantityFor(limit: Limit, quantity: Quantity): Decimal | undefined {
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

interface LogEntry {
  readonly at: number;
  readonly ref: string;
  readonly amount?: string;
}

export interface VelocityDeps {
  readonly kv: KeyValueStore;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

function subjectOf(limit: VelocityLimit, request: PolicyRequest): string | undefined {
  if (limit.per === 'tenant') return 'tenant';
  const subject = limit.per === 'session' ? request.sessionId : request.customer.id;
  return typeof subject === 'string' && subject.length > 0 ? subject : undefined;
}

type Reservation = 'reserved' | 'already_counted' | 'exceeded';

function entriesOf(value: unknown, since: number): LogEntry[] {
  const entries = typeof value === 'object' && value !== null ? (value as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(entries)) return [];
  return (entries as LogEntry[]).filter((entry) => typeof entry?.at === 'number' && typeof entry.ref === 'string' && entry.at > since);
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

function reserve(deps: VelocityDeps, scope: TenantScope, limit: VelocityLimit, key: string, ref: string, amount: Decimal | undefined): Promise<Reservation> {
  const max = limit.maxTotal === undefined ? undefined : (parseDecimal(limit.maxTotal) as Decimal);
  return change<Reservation>(deps, scope, key, limit.windowSeconds * 1000, (live) => {
    if (live.some((entry) => entry.ref === ref)) return { result: 'already_counted' };
    if (live.length + 1 > limit.maxCount) return { result: 'exceeded' };
    if (max && amount) {
      const total = live.reduce((sum, entry) => addDecimal(sum, parseDecimal(entry.amount) ?? ZERO), amount);
      if (compareDecimal(total, max) > 0) return { result: 'exceeded' };
    }
    const entry: LogEntry = { at: deps.clock.now(), ref, ...(amount ? { amount: formatDecimal(amount) } : {}) };
    return { entries: [...live, entry], result: 'reserved' };
  });
}

async function release(deps: VelocityDeps, scope: TenantScope, limit: VelocityLimit, key: string, ref: string): Promise<void> {
  await change(deps, scope, key, limit.windowSeconds * 1000, (live) => (live.some((entry) => entry.ref === ref) ? { entries: live.filter((entry) => entry.ref !== ref), result: undefined } : { result: undefined }));
}

/**
 * Takes a place for this request in every velocity limit that covers it, or reports the limits that
 * stop it. All or nothing: when one limit stops the request, the places already taken in the others
 * are given back. A request counted before under the same `ref` is not counted again. Any failure of
 * the store rejects with `unavailable`: a request is never let through uncounted.
 */
export async function reserveVelocity(deps: VelocityDeps, scope: TenantScope, limits: readonly Limit[], request: PolicyRequest, quantity: Quantity, ref: string): Promise<LimitHit[]> {
  tenantIdOf(scope);
  const taken: { limit: VelocityLimit; key: string }[] = [];
  const hits: LimitHit[] = [];
  try {
    for (const limit of limits) {
      if (limit.kind !== 'velocity') continue;
      const subject = subjectOf(limit, request);
      const amount = limit.maxTotal === undefined ? undefined : quantityFor(limit, quantity);
      if (subject === undefined || (limit.maxTotal !== undefined && !amount)) {
        hits.push(hit(limit, 'limit_unevaluable'));
        break;
      }
      const key = `${limit.id}.${deps.crypto.hash('sha-256', `${limit.per}\u0000${subject}`).value}`;
      const outcome = await reserve(deps, scope, limit, key, ref, amount);
      if (outcome === 'exceeded') {
        hits.push(hit(limit, 'limit_velocity_exceeded'));
        break;
      }
      if (outcome === 'reserved') taken.push({ limit, key });
    }
  } catch (error) {
    await Promise.allSettled(taken.map(({ limit, key }) => release(deps, scope, limit, key, ref)));
    throw unavailable('a velocity counter could not be read or changed', error);
  }
  // A place that cannot be given back stays counted: stricter than needed, never looser.
  if (hits.length > 0) await Promise.allSettled(taken.map(({ limit, key }) => release(deps, scope, limit, key, ref)));
  return hits;
}
