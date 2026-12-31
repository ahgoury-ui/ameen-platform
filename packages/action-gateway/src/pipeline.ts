/**
 * A request for an action, stage by stage: resolve the action, check the arguments, check what
 * must hold before a decision, claim the request, ask policy, and then either stop with the
 * decision, ask for confirmation, or go on to the binding and the executor. Every way out writes
 * one receipt and returns an outcome; nothing that happened inside is told to the caller beyond a
 * code and its governed wording.
 */
import { ErrorCodes, canonicalJson, isPlatformError, personKey, tenantIdOf, type ActionDef, type ActionOutcome, type ActionRequest, type Digest, type ErrorCode, type JsonObject, type PolicyDecision, type Tenant, type TenantId, type TenantScope, type UiPayload } from '@ameen/kernel';
import { admit, decideOn } from './admission.js';
import { digestOf, isRecord, isText, iso, keyOf, publicError } from './common.js';
import { createPending, discardPending, expiryOf, type ConfirmationMethod } from './confirmation.js';
import { UNKNOWN_ACTOR, isCustomer, isLevel, readActor, textOf } from './envelope.js';
import { failedOutcome, runAuthorised, settle, type Parts } from './execute.js';
import { aboutOf, mayStay, note, takeBack, type About } from './personal.js';
import { actionPart, bodyOf, nameFor, policyPart, refusedFields, writeBody, type Envelope } from './receipts.js';
import { advanceRequest, claimRequest, pendingReceipt, replayedOutcome, requestKey, type RequestHandle } from './requests.js';
import type { Deps } from './types.js';
import { watchRequest, type Known } from './watching.js';

/** What stands in for the digest of arguments that are not JSON at all, so that the receipt says so instead of naming a digest of something else. */
const NOT_JSON = 'ameen:arguments-not-json';

interface Call {
  readonly tenant: Tenant;
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly argumentHash: Digest;
  readonly request: ActionRequest;
  readonly envelope: Envelope;
  readonly about: JsonObject;
}

function envelopeOf(deps: Deps, tenantId: TenantId, request: ActionRequest, requestedAt: number): { readonly envelope: Envelope; readonly sound: boolean } {
  const actor = readActor(request?.actor);
  let argumentHash: Digest;
  let json = isRecord(request?.args);
  try {
    argumentHash = digestOf(deps.crypto, request.args);
  } catch {
    argumentHash = digestOf(deps.crypto, NOT_JSON);
    json = false;
  }
  const keyed = isText(request?.idempotencyKey, 256);
  const sound = actor !== undefined && json && keyed && isText(request.sessionId, 256) && isText(request.turnId, 256) && typeof request.actionId === 'string' && isCustomer(request.customer) && isRecord(request.channel) && isText(request.channel.kind, 64) && isLevel(request.strategyLevel);
  const envelope: Envelope = {
    tenantId,
    actor: actor ?? UNKNOWN_ACTOR,
    sessionId: nameFor(deps, tenantId, request?.sessionId),
    turnId: textOf(request?.turnId),
    ...(keyed ? { idempotencyKey: request.idempotencyKey } : {}),
    request: { requestedActionId: textOf(request?.actionId), argumentHash },
    requestedAt,
  };
  return { envelope, sound };
}

function summaryOf(action: ActionDef, args: JsonObject, decision: PolicyDecision & { effect: 'confirm' }, expiresAt: string): UiPayload {
  const title = action.title['en'] ?? Object.values(action.title)[0] ?? action.id;
  const prompt = decision.confirmation.prompt;
  return {
    component: 'confirmation',
    version: 1,
    props: { actionId: action.id, title: action.title, arguments: args, expiresAt, ...(prompt ? { prompt } : {}), ...(decision.confirmation.dualControl === true ? { dualControl: true } : {}) },
    fallbackText: title,
    actions: [
      { id: 'confirm', label: 'Confirm', kind: 'confirm' },
      { id: 'cancel', label: 'Cancel', kind: 'cancel' },
    ],
  };
}

/** Stores the pending action, writes the receipt that issued the token, and only then hands the token out. */
async function askConfirmation(deps: Deps, scope: TenantScope, call: Call, handle: RequestHandle, decision: PolicyDecision & { effect: 'confirm' }, person: About): Promise<ActionOutcome> {
  const { action, args, request, envelope, about } = call;
  const expiresAt = expiryOf(deps, decision.confirmation.expiresInMs);
  const method: ConfirmationMethod = decision.confirmation.dualControl === true ? 'dual_control' : 'customer_confirmation';
  const persons = [request.actor.id, request.actor.onBehalfOf?.id, request.customer.id, request.principal?.id, request.principal?.responsible?.id].filter((id): id is string => typeof id === 'string');
  const receiptId = deps.ids.next('rcp');
  const policy = policyPart(decision);
  let made: Awaited<ReturnType<typeof createPending>>;
  try {
    made = await createPending(deps, scope, envelope.tenantId, {
      requestId: handle.record.requestId, requestKey: handle.key, idempotencyKey: request.idempotencyKey, receiptId, action: actionPart(action), args, argumentHash: call.argumentHash,
      actor: envelope.actor, ...(request.customer.id === undefined ? {} : { customerId: request.customer.id }), authLevel: request.customer.authLevel, channel: { kind: request.channel.kind, ...(typeof request.channel.address === 'string' ? { address: request.channel.address } : {}) },
      sessionId: request.sessionId, strategyLevel: request.strategyLevel, method, persons: [...new Set(persons)], policy, createdAt: iso(deps.clock.now()), expiresAt,
    }, person);
  } catch {
    return settle(deps, scope, handle, envelope, refusedFields('precondition', ErrorCodes.UNAVAILABLE, about), failedOutcome(ErrorCodes.UNAVAILABLE));
  }
  try {
    await writeBody(deps, scope, bodyOf(deps, envelope, { stage: 'policy', outcome: 'awaiting_confirmation', ...about, policy, tokenHash: made.pending.tokenHash } as unknown as JsonObject, receiptId));
  } catch (error) {
    await discardPending(deps, scope, made.pending);
    throw error;
  }
  await advanceRequest(deps, scope, handle, { state: 'awaiting', pending: made.pending.tokenHash.value }).catch(() => undefined);
  return { status: 'confirmation_required', receiptId, confirmation: { token: made.token, actionId: action.id, expiresAt, summary: summaryOf(action, args, decision, expiresAt) } };
}

/** A key that is already known: the first outcome again when there is one and the request is the same, a refusal otherwise. */
async function replay(deps: Deps, scope: TenantScope, call: Call, handle: RequestHandle, fingerprint: string): Promise<ActionOutcome> {
  const outcome = handle.record.fingerprint === fingerprint ? replayedOutcome(handle.record) : undefined;
  if (!outcome) return settle(deps, scope, undefined, call.envelope, refusedFields('precondition', ErrorCodes.CONFLICT, call.about), failedOutcome(ErrorCodes.CONFLICT));
  const unwritten = pendingReceipt(handle.record);
  if (unwritten) {
    // The first attempt could not write its receipt. The same body under the same id completes it now.
    await writeBody(deps, scope, unwritten);
    await advanceRequest(deps, scope, handle, { receipt: null }).catch(() => undefined);
  }
  return outcome;
}

async function decide(deps: Deps, parts: Parts, scope: TenantScope, call: Call): Promise<ActionOutcome> {
  const { action, args, request, envelope, about } = call;
  const refuse = (code: ErrorCode, handle?: RequestHandle): Promise<ActionOutcome> => settle(deps, scope, handle, envelope, refusedFields('precondition', code, about), failedOutcome(code));
  const fingerprint = keyOf(deps.crypto, action.id, call.argumentHash.value, request.customer.id ?? '', request.sessionId, canonicalJson(envelope.actor));
  let claim: Awaited<ReturnType<typeof claimRequest>>;
  let person: About;
  try {
    person = await aboutOf(deps, scope, request.customer.id, request.erasureStamp);
    // Longer than the record, whose time begins again with each of its states.
    const [key, noteMs] = [requestKey(deps, request.idempotencyKey), 2 * deps.limits.requestRetentionMs];
    await note(deps, scope, person, 'r', key, noteMs);
    claim = await claimRequest(deps, scope, request.idempotencyKey, fingerprint, person.customerId === undefined ? undefined : personKey(deps.crypto, scope, person.customerId)).catch(async (error: unknown) => {
      await takeBack(deps, scope, person, 'r', key, noteMs);
      throw error;
    });
    await mayStay(deps, scope, person, 'r', claim.handle.key, claim.fresh);
  } catch (error) {
    return refuse(isPlatformError(error) && error.code === ErrorCodes.CONFLICT ? ErrorCodes.CONFLICT : ErrorCodes.UNAVAILABLE);
  }
  const { handle } = claim;
  if (!claim.fresh) return replay(deps, scope, call, handle, fingerprint);
  const question = { action, args, actor: envelope.actor, customer: request.customer, channel: request.channel, sessionId: request.sessionId, strategyLevel: request.strategyLevel, requestId: handle.record.requestId };
  let decision: PolicyDecision;
  try {
    decision = await decideOn(deps, scope, question);
  } catch {
    // No decision, for whatever reason, is never an allow.
    return refuse(ErrorCodes.UNAVAILABLE, handle);
  }
  const outcome = await carryOn(deps, parts, scope, call, handle, decision, person);
  // Under the name of the receipt, which is there by now. Nobody waits for it, and it can fail nothing.
  deps.facts?.keep(scope, { receiptId: outcome.receiptId, request: { ...question, at: decision.decidedAt }, ...(person.stamp === undefined ? {} : { erasureStamp: person.stamp }) });
  return outcome;
}

/** What follows from a decision. */
async function carryOn(deps: Deps, parts: Parts, scope: TenantScope, call: Call, handle: RequestHandle, decision: PolicyDecision, person: About): Promise<ActionOutcome> {
  const { tenant, action, args, request, envelope, about } = call;
  const policy = policyPart(decision) as unknown as JsonObject;
  switch (decision.effect) {
    case 'deny': {
      const { reasons } = decision;
      return settle(deps, scope, handle, envelope, { ...refusedFields('policy', ErrorCodes.POLICY_DENIED, about), policy }, (receiptId) => ({ status: 'denied', receiptId, reasons, error: publicError(ErrorCodes.POLICY_DENIED) }));
    }
    case 'step_up': {
      const { requiredAuthLevel } = decision;
      return settle(deps, scope, handle, envelope, { stage: 'policy', outcome: 'step_up_required', ...about, policy }, (receiptId) => ({ status: 'step_up_required', receiptId, requiredAuthLevel }));
    }
    case 'escalate': {
      const queue = typeof decision.queue === 'string' ? { queue: decision.queue } : {};
      return settle(deps, scope, handle, envelope, { stage: 'policy', outcome: 'escalated', ...about, policy }, (receiptId) => ({ status: 'escalated', receiptId, ...queue }));
    }
    case 'confirm':
      return askConfirmation(deps, scope, call, handle, decision, person);
    default:
      return runAuthorised(deps, parts, scope, { tenant, action, args, argumentHash: call.argumentHash, envelope, customer: request.customer, principal: request.principal, handle, policy: policyPart(decision) });
  }
}

export function handleRequest(deps: Deps, parts: Parts, scope: TenantScope, request: ActionRequest): Promise<ActionOutcome> {
  return watchRequest(deps.telemetry, (known) => handle(deps, parts, scope, request, known));
}

async function handle(deps: Deps, parts: Parts, scope: TenantScope, request: ActionRequest, known: Known): Promise<ActionOutcome> {
  const tenantId = tenantIdOf(scope);
  const { envelope, sound } = envelopeOf(deps, tenantId, request, deps.clock.now());
  const refuse = (stage: string, code: ErrorCode, more: JsonObject = {}): Promise<ActionOutcome> => settle(deps, scope, undefined, envelope, refusedFields(stage, code, more), failedOutcome(code));
  if (!sound) return refuse('resolution', ErrorCodes.VALIDATION_FAILED);
  const admitted = await admit(deps, scope, tenantId, { actionId: request.actionId, args: request.args, customer: request.customer, strategyLevel: request.strategyLevel });
  if (!admitted.ok) return refuse(admitted.stage, admitted.code, admitted.about);
  const { tenant, action, args, about } = admitted;
  known(action);
  return decide(deps, parts, scope, { tenant, action, args, argumentHash: envelope.request?.argumentHash as Digest, request, envelope, about });
}
