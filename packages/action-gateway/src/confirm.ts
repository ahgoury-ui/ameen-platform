/**
 * The answer to a confirmation request. A token is looked up in the tenant's own pending actions;
 * what it stands for must match who answers and where; it is used once, on whichever node gets
 * there first; and before the action runs it passes every check a new request passes, through the
 * same code (./admission.ts), under the session and the actor of the request that is being confirmed.
 */
import { ErrorCodes, canonicalJson, tenantIdOf, type ActionOutcome, type ActorRef, type ConfirmationProof, type ConfirmationSubmission, type CustomerRef, type ErrorCode, type JsonObject, type PolicyDecision, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { admit, decideOn } from './admission.js';
import { isRecord, isText, iso } from './common.js';
import { findPending, isExpired, sameAction, usePending, windowOf, type FoundPending, type PendingAction } from './confirmation.js';
import { UNKNOWN_ACTOR, isCustomer, readActor, textOf } from './envelope.js';
import { failedOutcome, runAuthorised, settle, type Parts } from './execute.js';
import { nameFor, refusedFields, writeBody, type Envelope } from './receipts.js';
import { advanceRequest, loadRequest, pendingReceipt, replayedOutcome, type RequestHandle } from './requests.js';
import type { Deps } from './types.js';
import { watchRequest, type Known } from './watching.js';

/** The permission a second person needs to approve an action under dual control. */
export const DUAL_CONTROL_PERMISSION = 'actions.confirm';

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

/**
 * Whether this answer may speak for the pending action: the customer it is for, in person, in the
 * session it was asked in; or, under dual control, a second person. Nobody else can say yes for a
 * customer: not the agent that proposed the action, not a member of staff, not a service.
 */
function mayAnswer(deps: Deps, scope: TenantScope, tenantId: TenantId, pending: PendingAction, submission: ConfirmationSubmission): Promise<boolean> | boolean {
  if (pending.method === 'dual_control') return secondPerson(deps, scope, tenantId, pending, submission);
  const { actor } = submission;
  const inPerson = actor.kind === 'customer' && actor.onBehalfOf === undefined && (pending.customerId === undefined || actor.id === pending.customerId);
  return inPerson && submission.sessionId === pending.sessionId && submission.customer.id === pending.customerId;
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

/** Refusals that say nothing against the pending action itself: it stays, and may be answered again when they no longer hold. */
const PASSING: readonly ErrorCode[] = [ErrorCodes.UNAVAILABLE, ErrorCodes.UNAUTHENTICATED, ErrorCodes.FORBIDDEN, ErrorCodes.TENANT_MISSING];

/**
 * Whether the decision of now asks for more than the pending action was granted under: a second
 * person where the customer alone was asked, or an answer within a time that has already passed.
 */
function stricter(deps: Deps, pending: PendingAction, decision: PolicyDecision & { effect: 'confirm' }): boolean {
  const { dualControl, expiresInMs } = decision.confirmation;
  if (dualControl === true && pending.method !== 'dual_control') return true;
  return expiresInMs !== undefined && !(deps.clock.now() < Date.parse(pending.createdAt) + windowOf(deps, expiresInMs));
}

/**
 * A yes. Before it counts, the pending action is put through everything a new request is put
 * through, by the same code, as things stand now: the tenant, the action, its arguments and the
 * identity they need, the ceilings, and policy. The request that policy is asked about is the one
 * that was proposed (its id, its session, its actor, its arguments), so a limit does not count it
 * a second time. Only then is the token used, and the binding and the connector are looked at
 * afresh by the same code that runs a request.
 */
async function accept(deps: Deps, parts: Parts, scope: TenantScope, answer: Answer, refuse: (code: ErrorCode, handle?: RequestHandle) => Promise<ActionOutcome>): Promise<ActionOutcome> {
  const { submission, entry, envelope } = answer;
  const { pending } = entry;
  const customer = customerOf(pending, submission);
  /** Uses the token up and refuses: what was asked about is no longer what would run. */
  const voided = async (code: ErrorCode): Promise<ActionOutcome> => ((await usePending(deps, scope, entry, false)) === 'used' ? refuse(code, await waiting(deps, scope, pending)) : reused(deps, scope, answer, refuse));
  const admitted = await admit(deps, scope, envelope.tenantId, { actionId: pending.action.id, args: pending.args, customer, strategyLevel: pending.strategyLevel });
  if (!admitted.ok) return PASSING.includes(admitted.code) ? refuse(admitted.code) : voided(ErrorCodes.CONFIRMATION_INVALID);
  const { tenant, action } = admitted;
  // The action and the arguments that would run must be the ones the customer was asked about.
  if (!sameAction(pending, action) || canonicalJson(admitted.args) !== canonicalJson(pending.args)) return voided(ErrorCodes.CONFIRMATION_INVALID);
  let decision: PolicyDecision;
  try {
    decision = await decideOn(deps, scope, { action, args: pending.args, actor: pending.actor, customer, channel: pending.channel, sessionId: pending.sessionId, strategyLevel: pending.strategyLevel, requestId: pending.requestId });
  } catch {
    // Policy gave no answer: the token stays, and the customer may answer again.
    return refuse(ErrorCodes.UNAVAILABLE);
  }
  // The customer agreed under rules that are no longer the ones in force.
  if (decision.policyVersion !== pending.policy.version) return voided(ErrorCodes.CONFIRMATION_INVALID);
  if (decision.effect === 'step_up') return refuse(ErrorCodes.UNAUTHENTICATED);
  if (decision.effect === 'deny' || decision.effect === 'escalate') return voided(ErrorCodes.POLICY_DENIED);
  // Still a question, but one that asks for more than this answer can give.
  if (decision.effect === 'confirm' && stricter(deps, pending, decision)) return voided(ErrorCodes.CONFIRMATION_INVALID);
  const use = await usePending(deps, scope, entry, true);
  if (use === 'expired') return refuse(ErrorCodes.CONFIRMATION_INVALID);
  if (use === 'taken') return reused(deps, scope, answer, refuse);
  const handle = await waiting(deps, scope, pending);
  if (!handle) return refuse(ErrorCodes.CONFLICT);
  const confirmation: ConfirmationProof = { method: pending.method, tokenHash: answer.entry.pending.tokenHash, confirmedBy: envelope.actor, confirmedAt: iso(deps.clock.now()) };
  return runAuthorised(deps, parts, scope, { tenant, action, args: pending.args, argumentHash: pending.argumentHash, envelope, customer, principal: submission.principal, handle, policy: { ...pending.policy, decidedAt: decision.decidedAt }, confirmation });
}

export function handleConfirmation(deps: Deps, parts: Parts, scope: TenantScope, submission: ConfirmationSubmission): Promise<ActionOutcome> {
  return answerPending(deps, parts, scope, submission);
}

/** `given`: the pending action, where whoever answers was shown it and has no token. */
export function answerPending(deps: Deps, parts: Parts, scope: TenantScope, submission: ConfirmationSubmission, given?: FoundPending): Promise<ActionOutcome> {
  return watchRequest(deps.telemetry, (known) => answered(deps, parts, scope, submission, given, known));
}

async function answered(deps: Deps, parts: Parts, scope: TenantScope, submission: ConfirmationSubmission, given: FoundPending | undefined, known: Known): Promise<ActionOutcome> {
  const tenantId = tenantIdOf(scope);
  const actor: ActorRef | undefined = readActor(submission?.actor);
  const base: Envelope = { tenantId, actor: actor ?? UNKNOWN_ACTOR, sessionId: nameFor(deps, tenantId, submission?.sessionId), turnId: textOf(submission?.turnId), requestedAt: deps.clock.now() };
  const sound = actor !== undefined && isText(submission.sessionId, 256) && isText(submission.turnId, 256) && isCustomer(submission.customer);
  let found: FoundPending;
  let lookedUp = true;
  try {
    found = given ?? (await findPending(deps, scope, tenantId, submission?.token));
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
  known(pending.action);
  const envelope: Envelope = { ...base, idempotencyKey: pending.idempotencyKey, continues: pending.receiptId, request: { requestedActionId: pending.action.id, argumentHash: pending.argumentHash } };
  const held = { action: pending.action, policy: pending.policy, tokenHash: pending.tokenHash } as unknown as JsonObject;
  const answer: Answer = { submission, entry, envelope, held };
  const refuse = (code: ErrorCode, handle?: RequestHandle): Promise<ActionOutcome> => settle(deps, scope, handle, envelope, refusedFields('confirmation', code, held), failedOutcome(code));
  if (!(await mayAnswer(deps, scope, tenantId, pending, submission))) return refuse(ErrorCodes.CONFIRMATION_INVALID);
  if (pending.state !== 'pending') return reused(deps, scope, answer, refuse);
  if (isExpired(deps, pending)) return refuse(ErrorCodes.CONFIRMATION_INVALID);
  if (submission.accepted !== true) {
    // Anything but a plain yes is a no.
    if ((await usePending(deps, scope, entry, false)) !== 'used') return reused(deps, scope, answer, refuse);
    return settle(deps, scope, await waiting(deps, scope, pending), envelope, { stage: 'confirmation', outcome: 'declined', ...held }, (receiptId) => ({ status: 'declined', receiptId }));
  }
  return accept(deps, parts, scope, answer, refuse);
}
