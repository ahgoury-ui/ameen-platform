/**
 * Writes that began and of which nobody knows how they ended: the process stopped in between, or
 * the system did not say. A note is written before a write starts and removed when its outcome is
 * known, so what is left are exactly those. They are never run again. Staff find out in the system
 * itself what became of one and record it; that record settles the request (0057).
 */
import { ErrorCodes, isPlatformError, tenantIdOf, type ActionOutcome, type ActorRef, type JsonObject, type PageOptions, type Principal, type ReceiptBody, type TenantScope } from '@ameen/kernel';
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
  /** `interrupted`: the process stopped before it could say. `unknown`: the system did not answer. */
  readonly reason: 'interrupted' | 'unknown';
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

/** Whether the request ended with an outcome that is known. Its note was left behind and is removed. */
async function isKnown(deps: Deps, scope: TenantScope, key: string, note: Note): Promise<boolean> {
  if (note.unknownSince !== undefined) return false;
  const handle = await loadRequest(deps, scope, key).catch(() => undefined);
  if (handle?.record.requestId !== note.requestId || handle.record.state !== 'settled') return false;
  const { error } = (handle.record.outcome ?? {}) as { error?: { code?: string } };
  if (error?.code === ErrorCodes.OUTCOME_UNKNOWN || note.settling !== undefined) return false;
  // The process stopped between the outcome and its receipt: the receipt is completed now.
  const unwritten = pendingReceipt(handle.record);
  if (unwritten) {
    await writeBody(deps, scope, unwritten);
    await advanceRequest(deps, scope, handle, { receipt: null }).catch(() => undefined);
  }
  await deps.storage.kv.delete(scope, UNFINISHED, key).catch(() => false);
  return true;
}

export const viewOf = (id: string, note: Note): UnfinishedWrite => ({
  id, requestId: note.requestId, actionId: String((note.authorised['action'] as JsonObject | undefined)?.['id'] ?? ''), sessionId: note.envelope.sessionId, turnId: note.envelope.turnId,
  actor: note.envelope.actor, startedAt: note.startedAt, execution: note.execution, reason: note.unknownSince === undefined ? 'interrupted' : 'unknown',
});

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
  if (!found || !note || note.envelope.tenantId !== tenantIdOf(scope) || (await isKnown(deps, scope, id, note))) throw fail(ErrorCodes.NOT_FOUND, 'write_unknown');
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
        // A request whose outcome is known and whose receipt cannot be completed now is not a write nobody knows the end of: its note stays for the next look, and the others are shown.
        const known = await isKnown(deps, scope, key, note).catch(() => true);
        if (!known) items.push(viewOf(key, note));
      }
      return { items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    settle: (scope, id, input) => settleWrite(deps, scope, id, input).catch((error: unknown) => {
      if (isPlatformError(error)) throw error;
      throw fail(ErrorCodes.UNAVAILABLE, 'record_unwritable');
    }),
  } satisfies UnfinishedWrites);
}
