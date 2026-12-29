/**
 * Carries the security events of one tenant to its receiver. The source is the ledger itself, read
 * after a place that is kept in the store, so nothing waits for a receiver, not a turn and not the
 * ledger, and a process that stops loses nothing. The place is moved only when the receiver has
 * answered that it took the events: it may see one twice, and knows it by `metadata.uid`; it does
 * not miss one without a record that says so.
 */
import { ErrorCodes, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type CryptoRegistry, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Outbound } from '@ameen/action-gateway';
import type { Secrets } from '@ameen/model-gateway';
import type { LedgerRecord, Trust } from '@ameen/trust';
import { eventOf, type NameOf } from './events.js';
import { EXPORT_NAMESPACE, STATE, isOver, stillToTell, type ExportSettings, type KeptExport } from './settings.js';

const CLAIM = 'claim';
const PAGE = 500;
const EVENTS_AT_ONCE = 100;
/** After a failure in smaller parts, for a receiver to which a request was too large. */
const EVENTS_AFTER_FAILURE = 10;
const REQUEST_MS = 10_000;
/** One turn at the ledger ends well before the claim on it does. */
const [ROUND_MS, CLAIM_MS] = [30_000, 90_000];
/** What the clocks of two nodes may differ by. */
const CLOCKS_MS = 5 * 60_000;
const LONGEST_WAIT_MS = 5 * 60_000;

export interface ExportState {
  /** Which export this is the place of. */
  readonly begins: number;
  /** Everything up to this record is delivered, or is no security event. */
  readonly after: number;
  /** The hash of that record: with another one there, it is not the ledger that was read. */
  readonly hash?: string;
  /** When the place was last moved. */
  readonly movedAt?: string;
  /** Addresses that were replaced up to this time have been told. */
  readonly told?: string;
  readonly attempts: number;
  readonly nextAt?: string;
  readonly failingSince?: string;
  readonly failure?: string;
  readonly deliveredAt?: string;
}
/** `off`: nothing to do. `busy`: another worker is at it. `waiting`: the receiver failed and is tried again later. `more`: there is more to send now. */
export type Ended = 'off' | 'busy' | 'waiting' | 'more' | 'done';
export interface Delivery {
  /** Goes on until there is nothing left, for half a minute at most, or until `isStopped` says so between two requests. */
  deliver(scope: TenantScope, isStopped?: () => boolean): Promise<Ended>;
  state(scope: TenantScope): Promise<ExportState | undefined>;
}
export interface DeliveryDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly ledger: Pick<Trust['ledger'], 'read'> & Pick<AuditLedgerPort, 'append'>;
  readonly settings: Pick<ExportSettings, 'read'>;
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly secrets: Pick<Secrets, 'resolve' | 'forget'>;
  readonly crypto: Pick<CryptoRegistry, 'mac' | 'importSecretKey'>;
  readonly clock: Clock;
  readonly node: string;
  /** Told of entries that were gone before they could be sent. */
  readonly onGap: (scope: TenantScope, entries: number) => void;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const codeOf = (error: unknown): string => {
  if (error instanceof Refused) return error.code;
  const reason = isPlatformError(error) ? (error.details?.['reason'] ?? error.code) : 'unreachable';
  return typeof reason === 'string' && /^[a-z0-9_]{1,64}$/.test(reason) ? reason : 'unreachable';
};

function namesWith(crypto: DeliveryDeps['crypto'], tenantId: string, salt: string): NameOf {
  const key = crypto.importSecretKey({ alg: 'hmac-sha-256', bytes: new Uint8Array(Buffer.from(salt, 'base64url')) });
  return (kind, id) => `${kind}-${Buffer.from(crypto.mac(key, JSON.stringify([tenantId, kind, id])).value, 'base64url').toString('hex').slice(0, 24)}`;
}

interface Next {
  readonly records: readonly LedgerRecord[];
  /** Entries that were removed before they were sent. */
  readonly missing: number;
  /** The place to go back to, when what was read is no longer what is there. */
  readonly back?: number;
}

/** What comes after the last record that was sent, if that is still the one that is there. */
async function pageAfter({ ledger }: DeliveryDeps, scope: TenantScope, state: ExportState): Promise<Next> {
  const { after, hash } = state;
  const from = hash === undefined ? after : after - 1;
  const { records, bounds } = await ledger.read(scope, { afterSequence: from, limit: PAGE });
  const same = hash === undefined || (records[0]?.sequence === after && records[0].hash.value === hash);
  const removed = bounds.firstRetained > after;
  if (bounds.last < after || (!same && !removed)) return { records: [], missing: 0, back: await wentBack(ledger, scope, state, bounds.last) };
  const missing = bounds.last > after ? Math.max(0, bounds.firstRetained - after - 1) : 0;
  return { records: records.filter(({ sequence }) => sequence > after), missing };
}

/**
 * The end of the ledger was lost, and two people had it go on from an earlier record: what was
 * written since has numbers that were sent before. The place to go back to is before the first of
 * the recoveries since the last look. Without one the ledger is damaged, and somebody has to see to that.
 */
async function wentBack(ledger: DeliveryDeps['ledger'], scope: TenantScope, { after, movedAt }: ExportState, last: number): Promise<number> {
  const since = Date.parse(movedAt ?? '') - CLOCKS_MS;
  let place: number | undefined;
  for (let end = last; end > 0; end -= PAGE) {
    const { records } = await ledger.read(scope, { afterSequence: Math.max(0, end - PAGE), limit: PAGE });
    for (const { kind, sequence, recordedAt } of records) if (kind === 'recovery' && Date.parse(recordedAt) >= since) place = Math.min(place ?? after, sequence - 1);
    if (records[0] === undefined || Date.parse(records[0].recordedAt) < since) break;
  }
  if (place === undefined) throw new Refused('ledger_damaged');
  return place;
}

const without = ({ hash: _of, ...rest }: ExportState): ExportState => rest;

/** One request, or one stretch without a security event. Returns the new place, or nothing when there is no more. */
type Step = (scope: TenantScope, kept: KeptExport, state: ExportState) => Promise<ExportState | undefined>;

function createStep(deps: DeliveryDeps): Step {
  const { ledger, outbound, secrets, clock } = deps;
  async function send(scope: TenantScope, { url, credentialRef, scheme }: KeptExport, events: readonly JsonObject[]): Promise<void> {
    const secret = await secrets.resolve(scope, credentialRef as Parameters<Secrets['resolve']>[1]);
    const pinned = await outbound.check(scope.tenantId, url);
    const { status } = await outbound.send(pinned, { method: 'POST', headers: { authorization: `${scheme} ${secret.reveal()}`, 'content-type': 'application/x-ndjson' }, body: events.map((event) => `${JSON.stringify(event)}\n`).join(''), maxResponseBytes: 65_536, timeoutMs: REQUEST_MS });
    if (status >= 200 && status < 300) return;
    // The secret may have been changed: the next try reads it again.
    if (status === 401 || status === 403) secrets.forget(credentialRef as Parameters<Secrets['forget']>[0]);
    throw new Refused(`answered_${status}`);
  }

  /** What is sent in one request, and up to where that goes. */
  function batchOf(scope: TenantScope, kept: KeptExport, records: readonly LedgerRecord[], most: number): { readonly events: readonly JsonObject[]; readonly last?: LedgerRecord } {
    const nameOf = namesWith(deps.crypto, scope.tenantId, kept.salt);
    const events: JsonObject[] = [];
    let last: LedgerRecord | undefined;
    for (const record of records) {
      if (events.length >= most || (kept.ends !== undefined && record.sequence > kept.ends)) break;
      const event = eventOf(scope.tenantId, record, nameOf);
      if (event) events.push(event);
      last = record;
    }
    return { events, ...(last ? { last } : {}) };
  }

  return async (scope, kept, state) => {
    const { records, missing, back } = await pageAfter(deps, scope, state);
    if (back !== undefined) return { ...without(state), after: back, movedAt: isoTimestamp(clock) };
    if (missing > 0) {
      // On record before the place is moved, so that it is said even if this process stops here.
      await ledger.append(scope, { type: 'security.export.gap', actor: { kind: 'system', id: 'security-export' }, subject: 'settings:security-export', data: { reason: 'removed_by_retention', from: state.after + 1, entries: missing }, occurredAt: isoTimestamp(clock) });
      deps.onGap(scope, missing);
      return { ...without(state), after: state.after + missing, movedAt: isoTimestamp(clock) };
    }
    // An address that was replaced gets what there is up to the record that says so.
    const old = stillToTell(kept, state.told, clock.now())[0];
    // A round that began before the change has brought it already.
    if (old && state.after >= old.until) return { begins: state.begins, attempts: 0, after: state.after, ...(state.hash === undefined ? {} : { hash: state.hash }), told: old.leftAt, movedAt: isoTimestamp(clock) };
    const to = old ? { ...kept, ...old, ends: old.until } : kept;
    const { events, last } = batchOf(scope, to, records, state.attempts > 0 ? EVENTS_AFTER_FAILURE : EVENTS_AT_ONCE);
    if (last === undefined) return undefined;
    if (events.length > 0) await send(scope, to, events);
    const { begins, deliveredAt, told } = state;
    // The new address begins with that same record, and has taken nothing yet.
    if (old && last.sequence >= old.until) return { begins, attempts: 0, after: old.until - 1, told: old.leftAt, movedAt: isoTimestamp(clock) };
    // A stretch with nothing to send says nothing about whether the receiver answers again.
    return { ...(events.length > 0 ? { begins, attempts: 0, ...(told === undefined ? {} : { told }) } : state), after: last.sequence, hash: last.hash.value, movedAt: isoTimestamp(clock), ...(events.length > 0 ? { deliveredAt: isoTimestamp(clock) } : deliveredAt === undefined ? {} : { deliveredAt }) };
  };
}

function failed(clock: Clock, state: ExportState, error: unknown): ExportState {
  const attempts = state.attempts + 1;
  const wait = Math.min(LONGEST_WAIT_MS, 1000 * 2 ** Math.min(attempts, 20));
  return { ...state, attempts, failure: codeOf(error), failingSince: state.failingSince ?? isoTimestamp(clock), nextAt: new Date(clock.now() + wait).toISOString() };
}

export function createDelivery(deps: DeliveryDeps): Delivery {
  const { storage: { kv }, settings, clock } = deps;
  const step = createStep(deps);
  const read = async (scope: TenantScope): Promise<{ readonly state?: ExportState; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, EXPORT_NAMESPACE, STATE);
    return found ? { state: found.value as unknown as ExportState, version: found.version } : { version: 0 };
  };
  const keep = (scope: TenantScope, state: ExportState, version: number): Promise<number> => kv.set(scope, EXPORT_NAMESPACE, STATE, state as unknown as JsonObject, { ifVersion: version });

  async function run(scope: TenantScope, kept: KeptExport, isStopped: () => boolean): Promise<Ended> {
    const until = clock.now() + ROUND_MS;
    const found = await read(scope);
    let version = found.version;
    let state = found.state?.begins === kept.begins ? found.state : { begins: kept.begins, after: kept.begins - 1, attempts: 0 };
    if (state.nextAt !== undefined && Date.parse(state.nextAt) > clock.now()) return 'waiting';
    while (!isOver(kept, state.after, clock.now())) {
      if (clock.now() >= until || isStopped()) return 'more';
      let next: ExportState | undefined;
      let ended: Ended | undefined;
      try {
        next = await step(scope, kept, state);
        if (next === undefined) return 'done';
      } catch (error) {
        [next, ended] = [failed(clock, state, error), 'waiting'];
      }
      // Kept only over what was read: when the claim ran out and another worker went on, its place counts.
      version = await keep(scope, next, version);
      state = next;
      if (ended) return ended;
    }
    return 'off';
  }

  return {
    state: async (scope) => (await read(scope)).state,
    async deliver(scope, isStopped = () => false) {
      const { kept } = await settings.read(scope);
      const { state } = kept === undefined ? {} : await read(scope);
      if (kept === undefined || isOver(kept, state?.begins === kept.begins ? state.after : 0, clock.now())) return 'off';
      let claim: number;
      try {
        claim = await kv.set(scope, EXPORT_NAMESPACE, CLAIM, { node: deps.node }, { ifVersion: 0, ttlMs: CLAIM_MS });
      } catch (error) {
        if (isConflict(error)) return 'busy';
        throw error;
      }
      try {
        return await run(scope, kept, isStopped);
      } catch (error) {
        if (isConflict(error)) return 'busy';
        throw error;
      } finally {
        await kv.delete(scope, EXPORT_NAMESPACE, CLAIM, { ifVersion: claim }).catch(() => undefined);
      }
    },
  };
}
