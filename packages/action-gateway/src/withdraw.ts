/**
 * Closing an idempotency key from outside. An executor is started only after the record of its key
 * was moved to `executing` over the version that was read, so a record that is settled first keeps
 * out every node that still holds the request, and every later request under the key. What was
 * started is left alone: nobody here knows how it ends. Decision 0122.
 */
import { ErrorCodes, isPlatformError, tenantIdOf, type ActionWithdrawal, type ActionWithdrawalRequest, type JsonObject, type TenantScope } from '@ameen/kernel';
import { digestOf, fail, isRecord, isText, keyOf } from './common.js';
import { PENDING } from './confirmation.js';
import { readActor } from './envelope.js';
import { failedOutcome } from './execute.js';
import { bodyOf, nameFor, refusedFields, writeBody, type Envelope } from './receipts.js';
import { advanceRequest, claimRequest, loadRequest, pendingReceipt, replayedOutcome, requestKey, storedOutcome, type RequestHandle } from './requests.js';
import type { Deps } from './types.js';

/** How often a record that changes under the hand is read again. It has three states before its last. */
const ATTEMPTS = 5;

function envelopeOf(deps: Deps, scope: TenantScope, request: ActionWithdrawalRequest): Envelope {
  const actor = readActor(request?.actor);
  if (!actor || !isText(request.idempotencyKey, 256) || !isText(request.sessionId, 256) || !isText(request.turnId, 256) || !isText(request.actionId, 128) || !isRecord(request.args)) throw fail(ErrorCodes.VALIDATION_FAILED, 'withdrawal_invalid');
  const tenantId = tenantIdOf(scope);
  return {
    tenantId, actor, sessionId: nameFor(deps, tenantId, request.sessionId), turnId: request.turnId, idempotencyKey: request.idempotencyKey,
    request: { requestedActionId: request.actionId, argumentHash: digestOf(deps.crypto, request.args) }, requestedAt: deps.clock.now(),
  };
}

/** The receipt of an outcome that stands, should its write have failed before. */
async function complete(deps: Deps, scope: TenantScope, handle: RequestHandle): Promise<void> {
  const unwritten = pendingReceipt(handle.record);
  if (!unwritten) return;
  await writeBody(deps, scope, unwritten);
  await advanceRequest(deps, scope, handle, { receipt: null }).catch(() => undefined);
}

async function close(deps: Deps, scope: TenantScope, handle: RequestHandle, envelope: Envelope): Promise<ActionWithdrawal> {
  const body = bodyOf(deps, envelope, refusedFields('resolution', ErrorCodes.CONFLICT));
  const outcome = storedOutcome(failedOutcome(ErrorCodes.CONFLICT)(body.id));
  // Unlike an outcome of the pipeline this one counts only when it is in the record: that is what closes the key.
  const closed = await advanceRequest(deps, scope, handle, { state: 'settled', outcome, receipt: body as unknown as JsonObject, withdrawn: true });
  // Nobody is asked any more. If it cannot be removed, an answer to it finds the key closed.
  if (handle.record.pending !== undefined) await deps.storage.kv.delete(scope, PENDING, handle.record.pending).catch(() => false);
  await complete(deps, scope, closed);
  return { state: 'withdrawn', receiptId: body.id };
}

export async function withdrawRequest(deps: Deps, scope: TenantScope, request: ActionWithdrawalRequest): Promise<ActionWithdrawal> {
  const envelope = envelopeOf(deps, scope, request);
  const { idempotencyKey } = request;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      // A key nobody used is taken first: a request that comes later then finds it taken, for something else.
      const handle = (await loadRequest(deps, scope, requestKey(deps, idempotencyKey))) ?? (await claimRequest(deps, scope, idempotencyKey, keyOf(deps.crypto, 'withdrawn', idempotencyKey))).handle;
      const { state, withdrawn } = handle.record;
      if (state === 'open' || state === 'awaiting') return await close(deps, scope, handle, envelope);
      const outcome = replayedOutcome(handle.record);
      if (!outcome) return { state: 'in_progress' };
      await complete(deps, scope, handle);
      return withdrawn ? { state: 'withdrawn', receiptId: outcome.receiptId } : { state: 'settled', outcome };
    } catch (error) {
      if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
    }
  }
  throw fail(ErrorCodes.UNAVAILABLE, 'request_record_changing');
}
