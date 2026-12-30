/**
 * Writes that began and of which nobody knows how they ended: the process stopped in between, or
 * the system did not say. A note is written before a write starts and removed when its outcome is
 * known, so what is left are exactly those. They are never run again. Staff find out in the system
 * itself what became of one and record it; that record settles the request (0057). A write whose
 * outcome is known and whose receipt could not be written yet is shown beside them, as what it is.
 */
import { ErrorCodes, errorTypeOf, isPlatformError, safeTelemetry, tenantIdOf, type ActionOutcome, type ActorRef, type JsonObject, type PageOptions, type Principal, type ReceiptBody, type TenantScope } from '@ameen/kernel';
import { digestOf, fail, invalid, iso, isRecord, publicError } from './common.js';
import { bodyOf, writeBody, type Envelope } from './receipts.js';
import { advanceRequest, loadRequest, pendingReceipt, storedOutcome, type RequestHandle } from './requests.js';
import type { Deps } from './types.js';

/** Key-value namespace: the key of a request to the note of its write. */
export const UNFINISHED = 'actions.unfinished';
export const SETTLE_PERMISSION = 'actions.settle';

interface Note {
  readonly requestId: string;
  readonly envelope: Envelope;
  /** What every receipt of this execution states: the action, the decision and the confirmation. */
  readonly authorised: JsonObject;
  readonly execution: JsonObject;
  readonly startedAt: string;
  /** Set when the call ended without the system saying what it did. */
  readonly unknownSince?: string;
  /** What staff recorded, while it is not known to be written everywhere. */
  readonly settling?: { readonly body: JsonObject; readonly outcome: JsonObject };
  /** The receipt of an outcome that is known, kept here while it cannot be written: the request is forgotten after its time, this note is not. */
  readonly outstanding?: { readonly body: JsonObject; readonly since: string };
}

export interface UnfinishedWrite {
  readonly id: string;
  readonly actionId: string;
  readonly requestId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly actor: ActorRef;
  readonly startedAt: string;
  /** Where the write went, as on a receipt. */
  readonly execution: JsonObject;
  /**
   * `interrupted`: the process stopped before it could say. `unknown`: the system did not answer.
   * `receipt_outstanding`: the outcome is known and its receipt could not be written yet; nothing is to be found out, and it goes by itself when receipts can be written.
   * `request_unreadable`: what is stored of its request is damaged, so nobody can say here whether it has an outcome; staff cannot record one.
   */
  readonly reason: 'interrupted' | 'unknown' | 'receipt_outstanding' | 'request_unreadable';
  /** With `receipt_outstanding`: the outcome that is known, as its receipt will state it. */
  readonly outcome?: string;
}

export interface SettleInput {
  readonly principal: Principal;
  /** What staff found in the system itself. */
  readonly carriedOut: boolean;
  /** How they know: at least 10 characters. */
  readonly note: string;
}

export interface UnfinishedWrites {
  /** Writes that can no longer be running and whose outcome is not known. A page may hold fewer than the limit. */
  list(scope: TenantScope, options?: PageOptions): Promise<{ readonly items: readonly UnfinishedWrite[]; readonly cursor?: string }>;
  /** Records what became of one. Needs `actions.settle`, from a member of staff. Nothing is sent to the system. */
  settle(scope: TenantScope, id: string, input: SettleInput): Promise<ActionOutcome>;
}

/** Before the write: if the note cannot be written, or another holds this request, the write does not start. */
export async function noteWrite(deps: Deps, scope: TenantScope, handle: RequestHandle, note: Omit<Note, 'requestId' | 'startedAt'>): Promise<void> {
  const value: Note = { ...note, requestId: handle.record.requestId, startedAt: iso(deps.clock.now()) };
  await deps.storage.kv.set(scope, UNFINISHED, handle.key, JSON.parse(JSON.stringify(value)) as JsonObject, { ifVersion: 0 });
}

/** After the write. A note that stays although the outcome is known is removed when it is next looked at. */
export async function clearNote(deps: Deps, scope: TenantScope, handle: RequestHandle): Promise<void> {
  await deps.storage.kv.delete(scope, UNFINISHED, handle.key).catch(() => false);
}

export async function markUnknown(deps: Deps, scope: TenantScope, handle: RequestHandle): Promise<void> {
  const found = await deps.storage.kv.get<JsonObject>(scope, UNFINISHED, handle.key).catch(() => undefined);
  if (found) await deps.storage.kv.set(scope, UNFINISHED, handle.key, { ...found.value, unknownSince: iso(deps.clock.now()) }, { ifVersion: found.version }).catch(() => undefined);
}

export const noteOf = (value: unknown): Note | undefined => (isRecord(value) && typeof value['requestId'] === 'string' && isRecord(value['envelope']) ? (value as unknown as Note) : undefined);

/** No call lasts longer than the longest time limit. Twice that, and a minute: then a write is over, whatever became of it. */
const mayStillRun = (deps: Deps, note: Note): boolean => note.unknownSince === undefined && deps.clock.now() < Date.parse(note.startedAt) + 2 * deps.limits.maxTimeoutMs + 60_000;

/**
 * `open`: nobody knows how it ended. `known`: it ended, and its note is gone. `unreadable`: what is
 * stored of its request is damaged, so nobody can say. Otherwise the outcome is known and its receipt is still to be written.
 */
type Seen = 'open' | 'known' | 'unreadable' | { readonly receipt: ReceiptBody };

/** Writes the receipt of an outcome that is known. Where that cannot be done now, the note keeps the receipt and says so each time it is looked at. */
async function complete(deps: Deps, scope: TenantScope, key: string, note: Note, receipt: ReceiptBody, handle: RequestHandle | undefined): Promise<Seen> {
  try {
    await writeBody(deps, scope, receipt);
  } catch (error) {
    if (note.outstanding === undefined) await deps.storage.kv.set(scope, UNFINISHED, key, { ...(note as unknown as JsonObject), outstanding: { body: receipt as unknown as JsonObject, since: iso(deps.clock.now()) } });
    safeTelemetry(deps.telemetry).log('warn', 'actions.receipt.outstanding', { 'ameen.tenant.id': tenantIdOf(scope), 'error.type': errorTypeOf(error) });
    return { receipt };
  }
  if (handle) await advanceRequest(deps, scope, handle, { receipt: null }).catch(() => undefined);
  await deps.storage.kv.delete(scope, UNFINISHED, key).catch(() => false);
  return 'known';
}

/**
 * The record of a request, or `unreadable` where what is stored for it is no such record or does
 * not open. That is told from a store that does not answer by the code of the error, and only
 * that one is taken: while the store is away nothing is known, and the call rejects.
 */
async function requestOf(deps: Deps, scope: TenantScope, key: string): Promise<RequestHandle | undefined | 'unreadable'> {
  try {
    return await loadRequest(deps, scope, key);
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.INTEGRITY_FAILED) return 'unreadable';
    throw error;
  }
}

/** What a note is about now, without writing anything. With an outcome that is known comes the record of its request, where there is one. */
async function judge(deps: Deps, scope: TenantScope, key: string, note: Note): Promise<Exclude<Seen, object> | { readonly receipt: ReceiptBody; readonly handle: RequestHandle | undefined }> {
  const found = await requestOf(deps, scope, key);
  // The system did not answer: nobody knows how it ended. Staff record it on the request, so a record that cannot be read refuses them before anything is written.
  if (note.unknownSince !== undefined && note.outstanding === undefined) return found === 'unreadable' ? 'unreadable' : 'open';
  const handle = found !== 'unreadable' && found?.record.requestId === note.requestId ? found : undefined;
  if (note.outstanding !== undefined) return { receipt: note.outstanding.body as unknown as ReceiptBody, handle };
  // A write whose outcome may be known is not taken for one nobody knows the end of, which staff could record over.
  if (found === 'unreadable') return 'unreadable';
  if (handle?.record.state !== 'settled') return 'open';
  const { error } = (handle.record.outcome ?? {}) as { error?: { code?: string } };
  if (error?.code === ErrorCodes.OUTCOME_UNKNOWN || note.settling !== undefined) return 'open';
  // The process stopped between the outcome and its receipt: the receipt is to be completed.
  const unwritten = pendingReceipt(handle.record);
  return unwritten ? { receipt: unwritten, handle } : 'known';
}

/** What a note is about now. A receipt that is due is written, and a note that was left behind although the outcome is known is removed. */
async function look(deps: Deps, scope: TenantScope, key: string, note: Note): Promise<Seen> {
  const judged = await judge(deps, scope, key, note);
  if (typeof judged === 'object') return complete(deps, scope, key, note, judged.receipt, judged.handle);
  if (judged === 'known') await deps.storage.kv.delete(scope, UNFINISHED, key).catch(() => false);
  return judged;
}

/** What is shown of a note. A receipt that the note itself keeps is said also where nobody looked further: the outcome is known. */
export const viewOf = (id: string, note: Note, seen: Exclude<Seen, 'known'> = note.outstanding ? { receipt: note.outstanding.body as unknown as ReceiptBody } : 'open'): UnfinishedWrite => ({
  id, requestId: note.requestId, actionId: String((note.authorised['action'] as JsonObject | undefined)?.['id'] ?? ''), sessionId: note.envelope.sessionId, turnId: note.envelope.turnId,
  actor: note.envelope.actor, startedAt: note.startedAt, execution: note.execution,
  ...(typeof seen === 'object' ? { reason: 'receipt_outstanding', outcome: String(seen.receipt.outcome) } : { reason: seen === 'unreadable' ? 'request_unreadable' : note.unknownSince === undefined ? 'interrupted' : 'unknown' }),
});

/** A note as whoever may only read is shown it: what is known of it now, with nothing written and nothing removed. Undefined when its write ended and only the note was left. */
export async function shownOf(deps: Deps, scope: TenantScope, id: string, note: Note): Promise<UnfinishedWrite | undefined> {
  const judged = await judge(deps, scope, id, note);
  return judged === 'known' ? undefined : viewOf(id, note, typeof judged === 'object' ? { receipt: judged.receipt } : judged);
}

/** Carries a recorded outcome to the request and to the receipts. Each step can be repeated, so an interrupted one is completed by the next call. */
async function finishSettling(deps: Deps, scope: TenantScope, id: string, note: Note & Required<Pick<Note, 'settling'>>): Promise<ActionOutcome> {
  const { body, outcome } = note.settling;
  const handle = await loadRequest(deps, scope, id);
  if (handle?.record.requestId === note.requestId) await advanceRequest(deps, scope, handle, { state: 'settled', outcome, receipt: null });
  await writeBody(deps, scope, body as unknown as ReceiptBody);
  await deps.storage.kv.delete(scope, UNFINISHED, id);
  return outcome as unknown as ActionOutcome;
}

async function settleWrite(deps: Deps, scope: TenantScope, id: string, { principal, carriedOut, note: why }: SettleInput): Promise<ActionOutcome> {
  if (!deps.identity) throw fail(ErrorCodes.FORBIDDEN, 'identity_missing');
  await deps.identity.authorize(scope, principal, SETTLE_PERMISSION);
  if (principal.kind !== 'staff') throw fail(ErrorCodes.FORBIDDEN, 'not_staff');
  if (typeof carriedOut !== 'boolean' || typeof why !== 'string' || why.trim().length < 10 || why.length > 2000) throw invalid('settle_input_invalid');
  const found = await deps.storage.kv.get(scope, UNFINISHED, id);
  const note = noteOf(found?.value);
  const seen = found && note && note.envelope.tenantId === tenantIdOf(scope) ? await look(deps, scope, id, note) : 'known';
  if (!found || !note || seen === 'known') throw fail(ErrorCodes.NOT_FOUND, 'write_unknown');
  // Nobody can say here whether it has an outcome: what staff would record could stand in the place of one.
  if (seen === 'unreadable') throw fail(ErrorCodes.INTEGRITY_FAILED, 'request_unreadable');
  // Its outcome is known: there is nothing for staff to find out, and what they would record must not stand in its place.
  if (seen !== 'open') throw fail(ErrorCodes.CONFLICT, 'receipt_outstanding');
  if (note.settling !== undefined) return finishSettling(deps, scope, id, { ...note, settling: note.settling });
  if (mayStillRun(deps, note)) throw fail(ErrorCodes.CONFLICT, 'write_may_still_run');
  const by: ActorRef = { kind: principal.kind, id: principal.id };
  const marker = { recordedByStaff: true };
  const fields = { stage: 'execution', ...note.authorised, execution: { ...note.execution, startedAt: note.startedAt, finishedAt: iso(deps.clock.now()) }, ...(carriedOut ? { outcome: 'executed', resultHash: digestOf(deps.crypto, marker) } : { outcome: 'failed', errorCode: ErrorCodes.UNAVAILABLE }) };
  const body = bodyOf(deps, note.envelope, fields as unknown as JsonObject);
  const outcome: ActionOutcome = carriedOut ? { status: 'executed', receiptId: body.id, result: marker } : { status: 'failed', receiptId: body.id, error: publicError(ErrorCodes.UNAVAILABLE, false) };
  await deps.ledger.append(scope, {
    type: 'action.outcome.recorded', actor: by, subject: `request:${note.requestId}`, occurredAt: iso(deps.clock.now()),
    data: { requestId: note.requestId, actionId: viewOf(id, note).actionId, carriedOut, note: why.trim(), receipt: body.id, startedAt: note.startedAt },
  });
  const settling = { body: body as unknown as JsonObject, outcome: storedOutcome(outcome) };
  try {
    // One of two people at the same moment, or the process that did end after all, comes second here and is refused.
    await deps.storage.kv.set(scope, UNFINISHED, id, { ...(note as unknown as JsonObject), settling }, { ifVersion: found.version });
  } catch (error) {
    await deps.ledger.append(scope, { type: 'action.outcome.record_void', actor: by, subject: `request:${note.requestId}`, occurredAt: iso(deps.clock.now()), data: { requestId: note.requestId, receipt: body.id } }).catch(() => undefined);
    throw error;
  }
  return finishSettling(deps, scope, id, { ...note, settling });
}

export function createUnfinished(deps: Deps): UnfinishedWrites {
  return Object.freeze({
    async list(scope, options = {}) {
      const page = await deps.storage.kv.list(scope, UNFINISHED, options);
      const items: UnfinishedWrite[] = [];
      for (const { key, value } of page.items) {
        const note = noteOf(value);
        if (!note || mayStillRun(deps, note)) continue;
        const seen = await look(deps, scope, key, note).catch((error: unknown) => {
          throw isPlatformError(error) ? error : fail(ErrorCodes.UNAVAILABLE, 'requests_unreadable');
        });
        if (seen !== 'known') items.push(viewOf(key, note, seen));
      }
      return { items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    settle: (scope, id, input) => settleWrite(deps, scope, id, input).catch((error: unknown) => {
      if (isPlatformError(error)) throw error;
      throw fail(ErrorCodes.UNAVAILABLE, 'record_unwritable');
    }),
  } satisfies UnfinishedWrites);
}
