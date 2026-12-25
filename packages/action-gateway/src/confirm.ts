/**
 * The answer to a confirmation request. A token is looked up in the tenant's own pending actions;
 * what it stands for must match who answers and where; it is used once, on whichever node gets
 * there first; and before the action runs policy is asked again, under the session and the actor
 * of the request that is being confirmed, so that a limit counts the request once.
 */
import { ErrorCodes, tenantIdOf, type ActionDef, type ActionOutcome, type ActorRef, type ConfirmationProof, type ConfirmationSubmission, type CustomerRef, type ErrorCode, type JsonObject, type PolicyDecision, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { isRecord, isText, iso } from './common.js';
import { findPending, isExpired, sameAction, usePending, type FoundPending, type PendingAction } from './confirmation.js';
import { UNKNOWN_ACTOR, checkDecision, flowTenant, isCustomer, readActor, textOf } from './envelope.js';
import { failedOutcome, runAuthorised, settle, type Parts } from './execute.js';
import { refusedFields, writeBody, type Envelope } from './receipts.js';
import { advanceRequest, loadRequest, pendingReceipt, replayedOutcome, type RequestHandle } from './requests.js';
import type { Deps } from './types.js';

/** The permission a second person needs to approve an action under dual control. */
export const DUAL_CONTROL_PERMISSION = 'conversations.handle';

type Entry = NonNullable<FoundPending['entry']>;

interface Answer {
  readonly submission: ConfirmationSubmission;
  readonly entry: Entry;
  readonly envelope: Envelope;
  /** What every receipt about this pending action states. */
  readonly held: JsonObject;
}

/** Whether a member of staff other than everyone the request counts as is answering, with the permission to. */
async function secondPerson(deps: Deps, scope: TenantScope, tenantId: TenantId, pending: PendingAction, submission: ConfirmationSubmission): Promise<boolean> {
  const principal: Principal | undefined = submission.principal;
  if (!isRecord(principal) || principal.kind !== 'staff' || principal.tenantId !== tenantId || !isText(principal.id, 256)) return false;
  if (principal.expiresAt !== undefined && !(deps.clock.now() < Date.parse(principal.expiresAt))) return false;
  if (submission.actor.kind !== 'staff' || submission.actor.id !== principal.id) return false;
  const persons = [principal.id, principal.responsible?.id].filter((id): id is string => typeof id === 'string');
  if (persons.some((id) => pending.persons.includes(id))) return false;
  if (!deps.identity) return false;
  return deps.identity.authorize(scope, principal, DUAL_CONTROL_PERMISSION).then(() => true, () => false);
}

/** Whether this answer may speak for the pending action: the customer it is for, in the session it was asked in; or, under dual control, a second person. */
function mayAnswer(deps: Deps, scope: TenantScope, tenantId: TenantId, pending: PendingAction, submission: ConfirmationSubmission): Promise<boolean> | boolean {
  if (pending.method === 'dual_control') return secondPerson(deps, scope, tenantId, pending, submission);
  return submission.sessionId === pending.sessionId && submission.customer.id === pending.customerId;
}

/**
 * The customer the confirmed action is for. The level is the one of the answering turn when the
 * customer answers, so a step-up in between counts; under dual control the customer is not the
 * one answering, and the level is the one the request was made at.
 */
function customerOf(pending: PendingAction, submission: ConfirmationSubmission): CustomerRef {
  return { ...(pending.customerId === undefined ? {} : { id: pending.customerId }), authLevel: pending.method === 'dual_control' ? pending.authLevel : submission.customer.authLevel };
}

/** A token that was already used: the first outcome again, when there is one. It never runs anything. */
async function reused(deps: Deps, scope: TenantScope, answer: Answer, refuse: (code: ErrorCode) => Promise<ActionOutcome>): Promise<ActionOutcome> {
  const { pending } = answer.entry;
  const handle = await loadRequest(deps, scope, pending.requestKey).catch(() => undefined);
  const outcome = handle && handle.record.requestId === pending.requestId ? replayedOutcome(handle.record) : undefined;
  if (!handle || !outcome) return refuse(ErrorCodes.CONFLICT);
  const unwritten = pendingReceipt(handle.record);
  if (unwritten) {
    await writeBody(deps, scope, unwritten);
    await advanceRequest(deps, scope, handle, { receipt: null }).catch(() => undefined);
  }
  return outcome;
}

/** The request's own record, when it still waits for this confirmation. */
async function waiting(deps: Deps, scope: TenantScope, pending: PendingAction): Promise<RequestHandle | undefined> {
  const handle = await loadRequest(deps, scope, pending.requestKey).catch(() => undefined);
  const open = handle?.record.state === 'open' || handle?.record.state === 'awaiting';
  return handle && handle.record.requestId === pending.requestId && open ? handle : undefined;
}

/**
 * Policy, asked again now that the answer is here. The request is the one that was proposed: its
 * id, its session, its actor and its arguments, so the decision is on the same request and a
 * limit does not count it a second time.
 */
async function decideAgain(deps: Deps, scope: TenantScope, action: ActionDef, pending: PendingAction, submission: ConfirmationSubmission): Promise<PolicyDecision | undefined> {
  try {
    return checkDecision(
      await deps.policy.decide(scope, {
        action,
        args: pending.args,
        actor: pending.actor,
        customer: customerOf(pending, submission),
        channel: pending.channel,
        sessionId: pending.sessionId,
        strategyLevel: pending.strategyLevel,
        at: iso(deps.clock.now()),
        requestId: pending.requestId,
      }),
    );
  } catch {
    return undefined;
  }
}

async function accept(deps: Deps, parts: Parts, scope: TenantScope, answer: Answer, refuse: (code: ErrorCode, handle?: RequestHandle) => Promise<ActionOutcome>): Promise<ActionOutcome> {
  const { submission, entry, envelope } = answer;
  const { pending } = entry;
  const tenant = flowTenant(envelope.tenantId);
  if (!tenant || tenant.status !== 'active') return refuse(ErrorCodes.FORBIDDEN);
  let action: ActionDef | undefined;
  try {
    action = await deps.packs.action(scope, pending.action.id);
  } catch {
    return refuse(ErrorCodes.UNAVAILABLE);
  }
  /** Uses the token up and refuses: what was asked about is no longer what would run. */
  const voided = async (code: ErrorCode): Promise<ActionOutcome> => ((await usePending(deps, scope, entry, false)) ? refuse(code, await waiting(deps, scope, pending)) : reused(deps, scope, answer, refuse));
  if (!sameAction(pending, action)) return voided(ErrorCodes.CONFIRMATION_INVALID);
  const decision = await decideAgain(deps, scope, action, pending, submission);
  // Policy gave no answer: the token stays, and the customer may answer again.
  if (!decision) return refuse(ErrorCodes.UNAVAILABLE);
  // The customer agreed under rules that are no longer the ones in force.
  if (decision.policyVersion !== pending.policy.version) return voided(ErrorCodes.CONFIRMATION_INVALID);
  if (decision.effect === 'step_up') return refuse(ErrorCodes.UNAUTHENTICATED);
  if (decision.effect === 'deny' || decision.effect === 'escalate') return voided(ErrorCodes.POLICY_DENIED);
  if (!(await usePending(deps, scope, entry, true))) return reused(deps, scope, answer, refuse);
  const handle = await waiting(deps, scope, pending);
  if (!handle) return refuse(ErrorCodes.CONFLICT);
  const confirmation: ConfirmationProof = { method: pending.method, tokenHash: answer.entry.pending.tokenHash, confirmedBy: envelope.actor, confirmedAt: iso(deps.clock.now()) };
  return runAuthorised(deps, parts, scope, {
    tenant,
    action,
    args: pending.args,
    argumentHash: pending.argumentHash,
    envelope,
    customer: customerOf(pending, submission),
    principal: submission.principal,
    handle,
    policy: { ...pending.policy, decidedAt: decision.decidedAt },
    confirmation,
  });
}

export async function handleConfirmation(deps: Deps, parts: Parts, scope: TenantScope, submission: ConfirmationSubmission): Promise<ActionOutcome> {
  const tenantId = tenantIdOf(scope);
  const actor: ActorRef | undefined = readActor(submission?.actor);
  const base: Envelope = { tenantId, actor: actor ?? UNKNOWN_ACTOR, sessionId: textOf(submission?.sessionId), turnId: textOf(submission?.turnId), requestedAt: deps.clock.now() };
  const sound = actor !== undefined && isText(submission.sessionId, 256) && isText(submission.turnId, 256) && isCustomer(submission.customer);
  let found: FoundPending;
  let lookedUp = true;
  try {
    found = await findPending(deps, scope, tenantId, submission?.token);
  } catch {
    found = { tokenHash: deps.crypto.hash('sha-256', textOf(submission?.token)) };
    lookedUp = false;
  }
  const entry = sound ? found.entry : undefined;
  if (!entry) {
    // Nothing of this tenant matches: there is no action and no argument to state, only the digest of what was presented.
    const code = lookedUp ? ErrorCodes.CONFIRMATION_INVALID : ErrorCodes.UNAVAILABLE;
    return settle(deps, scope, undefined, base, refusedFields('token', code, { tokenHash: found.tokenHash as unknown as JsonObject }), failedOutcome(code));
  }
  const { pending } = entry;
  const envelope: Envelope = { ...base, idempotencyKey: pending.idempotencyKey, continues: pending.receiptId, request: { requestedActionId: pending.action.id, argumentHash: pending.argumentHash } };
  const held = { action: pending.action, policy: pending.policy, tokenHash: pending.tokenHash } as unknown as JsonObject;
  const answer: Answer = { submission, entry, envelope, held };
  const refuse = (code: ErrorCode, handle?: RequestHandle): Promise<ActionOutcome> => settle(deps, scope, handle, envelope, refusedFields('confirmation', code, held), failedOutcome(code));
  if (!(await mayAnswer(deps, scope, tenantId, pending, submission))) return refuse(ErrorCodes.CONFIRMATION_INVALID);
  if (pending.state !== 'pending') return reused(deps, scope, answer, refuse);
  if (isExpired(deps, pending)) return refuse(ErrorCodes.CONFIRMATION_INVALID);
  if (submission.accepted !== true) {
    // Anything but a plain yes is a no.
    if (!(await usePending(deps, scope, entry, false))) return reused(deps, scope, answer, refuse);
    return settle(deps, scope, await waiting(deps, scope, pending), envelope, { stage: 'confirmation', outcome: 'declined', ...held }, (receiptId) => ({ status: 'declined', receiptId }));
  }
  return accept(deps, parts, scope, answer, refuse);
}
