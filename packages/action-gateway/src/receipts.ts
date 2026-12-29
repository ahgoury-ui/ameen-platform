/**
 * Receipts of the pipeline. Every way a request can end writes exactly one, in the kernel's shape
 * for the stage that settled it. A receipt that cannot be written is an error of the call itself:
 * the gateway gives no outcome it has no record of.
 */
import { ErrorCodes, sessionName, type ActionDef, type ActorRef, type Digest, type ErrorCode, type JsonObject, type PolicyDecision, type PolicyReason, type Receipt, type ReceiptAction, type ReceiptBody, type ReceiptPolicy, type TenantId, type TenantScope } from '@ameen/kernel';
import { fail, iso } from './common.js';
import type { Deps } from './types.js';

/** What every receipt of one request repeats. */
export interface Envelope {
  readonly tenantId: TenantId;
  readonly actor: ActorRef;
  /** The name of the session, made by `nameFor`. */
  readonly sessionId: string;
  readonly turnId: string;
  readonly idempotencyKey?: string;
  /** The receipt of the earlier step this one takes up again. */
  readonly continues?: string;
  /** Absent only for an answer to a confirmation that matched nothing. */
  readonly request?: { readonly requestedActionId: string; readonly argumentHash: Digest };
  /** When the call arrived, in milliseconds. */
  readonly requestedAt: number;
}

/** What a receipt and a note call the session: its id is a secret, and in neither. */
export const nameFor = (deps: Pick<Deps, 'crypto'>, tenantId: string, sessionId: unknown): string => (typeof sessionId === 'string' && sessionId !== '' ? sessionName(deps.crypto, tenantId, sessionId) : '');

const WRITE_ATTEMPTS = 3;

export function actionPart(action: ActionDef): ReceiptAction {
  return { id: String(action.id), version: String(action.version), access: action.access, riskTier: action.riskTier };
}

/** The decision as it was given: version, effect, reasons and time are copied, never restated. */
export function policyPart<E extends PolicyDecision['effect']>(decision: PolicyDecision & { readonly effect: E }): ReceiptPolicy<E> {
  const reasons = decision.reasons.map((reason): PolicyReason => ({ code: reason.code, ...(reason.ruleId === undefined ? {} : { ruleId: reason.ruleId }), ...(reason.message === undefined ? {} : { message: reason.message }) }));
  return { version: decision.policyVersion, effect: decision.effect, reasons: reasons as unknown as ReceiptPolicy<E>['reasons'], decidedAt: decision.decidedAt };
}

/** The body of a receipt: what every receipt has, then the fields of its stage. */
export function bodyOf(deps: Deps, envelope: Envelope, fields: JsonObject, id: string = deps.ids.next('rcp')): ReceiptBody {
  const now = deps.clock.now();
  return {
    id,
    schemaVersion: 1,
    tenantId: envelope.tenantId,
    actor: envelope.actor,
    sessionId: envelope.sessionId,
    turnId: envelope.turnId,
    ...(envelope.idempotencyKey === undefined ? {} : { idempotencyKey: envelope.idempotencyKey }),
    ...(envelope.continues === undefined ? {} : { continues: envelope.continues }),
    timings: { requestedAt: iso(envelope.requestedAt), recordedAt: iso(now), durationMs: Math.max(0, now - envelope.requestedAt) },
    ...(envelope.request ?? {}),
    ...fields,
  } as unknown as ReceiptBody;
}

/**
 * Writes a receipt, again with the same body when the write fails: an id is written once, so
 * repeating is safe. `unavailable` when it cannot be written at all.
 */
export async function writeBody(deps: Deps, scope: TenantScope, body: ReceiptBody): Promise<Receipt> {
  let cause: unknown;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    try {
      return await deps.ledger.writeReceipt(scope, body);
    } catch (error) {
      cause = error;
    }
  }
  throw Object.assign(fail(ErrorCodes.UNAVAILABLE, 'receipt_unwritable'), { cause });
}

export function writeReceipt(deps: Deps, scope: TenantScope, envelope: Envelope, fields: JsonObject): Promise<Receipt> {
  return writeBody(deps, scope, bodyOf(deps, envelope, fields));
}

/** The fields of a refusal at a stage. */
export function refusedFields(stage: string, errorCode: ErrorCode, more: JsonObject = {}): JsonObject {
  return { stage, outcome: 'refused', errorCode, ...more };
}
