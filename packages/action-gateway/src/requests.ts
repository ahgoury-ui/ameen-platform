/**
 * One record per request, under the caller's idempotency key. It is what makes a key execute at
 * most once: the record is claimed before policy is asked, moved to `executing` by compare-and-set
 * before an executor is started, and keeps the outcome, so that a repeated request or a repeated
 * confirmation is given the first outcome instead of a second execution.
 */
import { ErrorCodes, isPlatformError, type ActionLookup, type ActionOutcome, type JsonObject, type ReceiptBody, type TenantScope } from '@ameen/kernel';
import { fail, iso, isRecord, keyOf } from './common.js';
import type { Deps } from './types.js';

/** Key-value namespace: digest of the idempotency key to the request's record. */
export const REQUESTS = 'actions.requests';

export type RequestState = 'open' | 'awaiting' | 'executing' | 'settled';

export interface RequestRecord {
  /** Made by the gateway, unique, the same for every decision on this request. */
  readonly requestId: string;
  /** Digest of what was asked and by whom: a key reused for anything else is refused. */
  readonly fingerprint: string;
  /** Whose request it is, as a digest: what an index names is given out and erased only for them. */
  readonly person?: string;
  readonly state: RequestState;
  readonly createdAt: string;
  /** The outcome as it was returned. Never holds a confirmation token. */
  readonly outcome?: JsonObject;
  /** The body of the final receipt while it is not known to be written. */
  readonly receipt?: JsonObject;
  /** While it waits for a confirmation: where the pending action is kept. */
  readonly pending?: string;
  /** The key was closed by whoever asked, before anything was started. */
  readonly withdrawn?: true;
}

export interface RequestHandle {
  readonly key: string;
  readonly version: number;
  readonly record: RequestRecord;
}

const STATES: readonly RequestState[] = ['open', 'awaiting', 'executing', 'settled'];

const OUTCOMES: readonly ActionOutcome['status'][] = ['executed', 'confirmation_required', 'step_up_required', 'escalated', 'declined', 'denied', 'failed'];

/** An outcome as the gateway returns one: it says how the request ended and names its receipt. */
const isOutcome = (value: unknown): boolean => isRecord(value) && OUTCOMES.includes(value['status'] as ActionOutcome['status']) && typeof value['receiptId'] === 'string';
/** The body of a receipt as far as anything is read from it here: its id and the outcome it states. */
const isReceipt = (value: unknown): boolean => isRecord(value) && typeof value['id'] === 'string' && typeof value['outcome'] === 'string';

/**
 * The record as the gateway writes it, in its form and in its contents: a request that is settled
 * has an outcome, and what is kept of an outcome or of a receipt is one. Anything else was not
 * written here, and nothing is read out of it.
 */
function read(value: unknown): RequestRecord {
  const whole = isRecord(value) && typeof value['requestId'] === 'string' && typeof value['fingerprint'] === 'string' && STATES.includes(value['state'] as RequestState)
    && (value['outcome'] === undefined ? value['state'] !== 'settled' : isOutcome(value['outcome'])) && (value['receipt'] === undefined || isReceipt(value['receipt']));
  if (!whole) throw fail(ErrorCodes.INTEGRITY_FAILED, 'request_record_unreadable');
  return value as unknown as RequestRecord;
}

export const requestKey = (deps: Deps, idempotencyKey: string): string => keyOf(deps.crypto, 'request', idempotencyKey);

export async function loadRequest(deps: Deps, scope: TenantScope, key: string): Promise<RequestHandle | undefined> {
  const entry = await deps.storage.kv.get(scope, REQUESTS, key);
  return entry && { key, version: entry.version, record: read(entry.value) };
}

/**
 * Claims the key for a new request. `fresh: false` when the key is already known: the handle is
 * then the record that is there, whoever wrote it.
 */
export async function claimRequest(deps: Deps, scope: TenantScope, idempotencyKey: string, fingerprint: string, person?: string): Promise<{ readonly fresh: boolean; readonly handle: RequestHandle }> {
  const key = requestKey(deps, idempotencyKey);
  const record: RequestRecord = { requestId: deps.ids.next('req'), fingerprint, ...(person === undefined ? {} : { person }), state: 'open', createdAt: iso(deps.clock.now()) };
  try {
    const version = await deps.storage.kv.set(scope, REQUESTS, key, record as unknown as JsonObject, { ifVersion: 0, ttlMs: deps.limits.requestRetentionMs });
    return { fresh: true, handle: { key, version, record } };
  } catch (error) {
    if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
  }
  const existing = await loadRequest(deps, scope, key);
  // Gone between the two calls: it expired. The caller is told to come again rather than given a guess.
  if (!existing) throw fail(ErrorCodes.CONFLICT, 'request_record_changed');
  return { fresh: false, handle: existing };
}

/** Writes the next state over the version that was read. `conflict` when someone else wrote in between. `receipt: null` removes the kept body. */
export async function advanceRequest(deps: Deps, scope: TenantScope, handle: RequestHandle, patch: { readonly state?: RequestState; readonly outcome?: JsonObject; readonly receipt?: JsonObject | null; readonly pending?: string; readonly withdrawn?: true }): Promise<RequestHandle> {
  const { receipt: current, pending: held, ...rest } = handle.record;
  const receipt = patch.receipt === undefined ? current : (patch.receipt ?? undefined);
  const record: RequestRecord = { ...rest, ...(patch.state ? { state: patch.state } : {}), ...(patch.outcome ? { outcome: patch.outcome } : {}), ...(receipt ? { receipt } : {}), ...(patch.withdrawn ? { withdrawn: true } : {}), ...((patch.pending ?? held) !== undefined && (patch.state ?? handle.record.state) === 'awaiting' ? { pending: patch.pending ?? held } : {}) } as RequestRecord;
  const version = await deps.storage.kv.set(scope, REQUESTS, handle.key, record as unknown as JsonObject, { ifVersion: handle.version, ttlMs: deps.limits.requestRetentionMs });
  return { key: handle.key, version, record };
}

/** The outcome in the form it is stored and replayed. */
export function storedOutcome(outcome: ActionOutcome): JsonObject {
  return structuredClone(outcome) as unknown as JsonObject;
}

export function replayedOutcome(record: RequestRecord): ActionOutcome | undefined {
  return record.state === 'settled' && record.outcome ? (structuredClone(record.outcome) as unknown as ActionOutcome) : undefined;
}

/** What became of a key, read from its record. Nothing is written and nothing is started. */
export async function lookupRequest(deps: Deps, scope: TenantScope, idempotencyKey: unknown): Promise<ActionLookup> {
  if (typeof idempotencyKey !== 'string' || idempotencyKey === '' || idempotencyKey.length > 256) return { state: 'none' };
  const handle = await loadRequest(deps, scope, requestKey(deps, idempotencyKey));
  if (!handle) return { state: 'none' };
  const { record } = handle;
  if (record.state === 'open') return { state: 'received' };
  if (record.state === 'awaiting') return { state: 'awaiting_confirmation' };
  const outcome = replayedOutcome(record);
  return outcome ? { state: 'settled', outcome } : { state: 'in_progress' };
}

export const pendingReceipt = (record: RequestRecord): ReceiptBody | undefined => record.receipt as unknown as ReceiptBody | undefined;
