import type { ActionBinding, ActionDef, ExecutorKind } from '../contracts/action.js';
import type { ActionAccess, ActorRef, AuthLevel, AutonomyLevel, ChannelRef, CustomerRef, DataClassification, IsoTimestamp, RegionTag } from '../contracts/common.js';
import type { DelegatedCredential, Principal } from '../contracts/identity.js';
import type { PolicyReason } from '../contracts/policy.js';
import type { ConfirmationRequest } from '../contracts/turn.js';
import type { SecretRef } from '../config/secret-ref.js';
import type { PublicError } from '../errors.js';
import type { JsonObject, JsonValue } from '../json.js';
import type { TenantScope } from '../tenant/scope.js';

/** A request, from the runtime, to run an action for a customer. */
export interface ActionRequest {
  readonly actionId: string;
  readonly args: JsonObject;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  /** From the turn. The gateway exchanges its token for a credential when the binding's system needs the call to run as the caller. */
  readonly principal?: Principal;
  readonly channel: ChannelRef;
  readonly sessionId: string;
  readonly turnId: string;
  readonly strategyLevel: AutonomyLevel;
  /** The same key never executes twice. */
  readonly idempotencyKey: string;
  /** From the `ErasurePort`, taken when the turn began: the gateway keeps nothing about the customer once their data was erased since. */
  readonly erasureStamp?: string;
}

/** The answer to a confirmation request: the customer's, or under dual control the second person's. */
export interface ConfirmationSubmission {
  readonly token: string;
  readonly accepted: boolean;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  /**
   * Whoever is answering, from the turn that carries the answer. The pending action was stored
   * without any token, so this is the only principal a confirmed action can run as.
   */
  readonly principal?: Principal;
  readonly sessionId: string;
  readonly turnId: string;
}

export interface ActionLookupQuery {
  readonly idempotencyKey: string;
}

/**
 * - `none`: no record under the key. The request never arrived, or its record is kept no longer.
 * - `received`: the request arrived and nothing was carried out for it.
 * - `awaiting_confirmation`: it waits for an answer to its confirmation; nothing was carried out.
 * - `in_progress`: an executor was started and no outcome is on record. Whether the system acted is not known.
 * - `settled`: the outcome as it was first returned, also when it came through a confirmation.
 */
export type ActionLookup =
  | { readonly state: 'none' | 'received' | 'awaiting_confirmation' | 'in_progress' }
  | { readonly state: 'settled'; readonly outcome: ActionOutcome };

/** Enough of a request to close its key and to say in a receipt what was closed. */
export type ActionWithdrawalRequest = Pick<ActionRequest, 'idempotencyKey' | 'actionId' | 'args' | 'actor' | 'sessionId' | 'turnId'>;

/**
 * - `withdrawn`: nothing was carried out under the key, and nothing ever will be. The receipt says so.
 * - `in_progress`: an executor was started and no outcome is on record. Whether the system acted is not known.
 * - `settled`: the outcome that stood already; withdrawing changed nothing.
 */
export type ActionWithdrawal =
  | { readonly state: 'withdrawn'; readonly receiptId: string }
  | { readonly state: 'in_progress' }
  | { readonly state: 'settled'; readonly outcome: ActionOutcome };

/** Every outcome names the receipt that records it. Only `executed` carries a result, already masked. */
export type ActionOutcome =
  | { readonly status: 'executed'; readonly receiptId: string; readonly result: JsonValue }
  | { readonly status: 'confirmation_required'; readonly receiptId: string; readonly confirmation: ConfirmationRequest }
  | { readonly status: 'step_up_required'; readonly receiptId: string; readonly requiredAuthLevel: AuthLevel }
  | { readonly status: 'escalated'; readonly receiptId: string; readonly queue?: string }
  /** The customer answered a confirmation with no. */
  | { readonly status: 'declined'; readonly receiptId: string }
  | { readonly status: 'denied'; readonly receiptId: string; readonly reasons: readonly PolicyReason[]; readonly error: PublicError }
  | { readonly status: 'failed'; readonly receiptId: string; readonly error: PublicError };

/**
 * The only path to a business system: validate, decide by policy, confirm, resolve the binding,
 * execute, mask, write the receipt. Refusals are outcomes, not exceptions.
 *
 * An executor is reached through `request` or `confirm` and in no other way, and each carries the
 * principal of the caller who is present at that moment:
 *
 * | how the action arrives | principal |
 * |---|---|
 * | a turn proposes it | `ActionRequest.principal`, from `TurnRequest.principal` |
 * | the customer confirms it | `ConfirmationSubmission.principal`, from the turn that carries the answer |
 * | a second person approves it (dual control) | the approver's, on the submission; it is exchanged only if the approver is the customer the action is for |
 * | after a step-up or an escalation | a new `request` by the re-authenticated customer or by the person the case went to, with that caller's principal |
 * | under a mandate, by the customer's own agent | `ActionRequest.principal` is the agent's; its token is what the exchange receives |
 * | a workflow step or a resumed turn with no caller present | none: nothing stored carries a token |
 *
 * When the binding's system needs the call to run as the caller and the principal is absent, has no
 * token, or is neither the customer nor an agent holding that customer's verified mandate, the
 * gateway refuses at the binding stage with `credential_missing`. It never falls back to the
 * connector's own credential for such a binding.
 */
export interface ActionGatewayPort {
  request(scope: TenantScope, request: ActionRequest): Promise<ActionOutcome>;
  confirm(scope: TenantScope, submission: ConfirmationSubmission): Promise<ActionOutcome>;
  /**
   * What became of the request with this idempotency key. It reads the request's record and does
   * nothing else: it starts nothing, repeats nothing and writes no receipt. For a caller that was
   * interrupted and must not send a write a second time to find out.
   */
  lookup(scope: TenantScope, query: ActionLookupQuery): Promise<ActionLookup>;
  /**
   * Closes the idempotency key, unless something was started under it. After `withdrawn` a request
   * or a confirmation under this key carries out nothing, also one that is on its way or comes
   * later, on any node. For a caller that was interrupted and means to ask again under a new key.
   * It rejects when it cannot say, and then nothing may be concluded.
   */
  withdraw(scope: TenantScope, request: ActionWithdrawalRequest): Promise<ActionWithdrawal>;
}

export interface ExecutionRequest {
  readonly action: ActionDef;
  readonly binding: ActionBinding;
  /** Arguments after the binding's argument mapping. */
  readonly args: JsonObject;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  /**
   * A credential issued for this caller and this target, when the call must run as the caller. It is
   * used beside the connector's own `credentialRef`, not in place of the binding's approval, and
   * never appears in the result, the receipt or a log.
   */
  readonly delegated?: DelegatedCredential;
  readonly idempotencyKey: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ExecutionResult {
  /** The raw result, before result mapping and masking. */
  readonly data: JsonValue;
  /** What was called, for the receipt. No credentials. */
  readonly target: string;
  readonly region?: RegionTag;
  readonly startedAt: IsoTimestamp;
  readonly finishedAt: IsoTimestamp;
}

/** Carries out one kind of binding. Called only by the action gateway, after policy and confirmation. */
export interface ActionExecutor {
  readonly kind: ExecutorKind;
  execute(scope: TenantScope, request: ExecutionRequest): Promise<ExecutionResult>;
}

/** A tenant system registered with the platform. Location and settings are not secret; credentials are references. */
export interface ConnectorDef {
  readonly id: string;
  /** Names a registered `ConnectorAdapter`. */
  readonly kind: string;
  readonly displayName: string;
  readonly region: RegionTag;
  /** Base URL, host and database, or file location. Never contains credentials. */
  readonly location: string;
  readonly credentialRef?: SecretRef;
  /** A read-only connector refuses every write, whatever the binding says. */
  readonly readOnly: boolean;
  readonly enabled: boolean;
  readonly settings: JsonObject;
}

export interface ConnectorField {
  readonly name: string;
  readonly type: string;
  readonly classification: DataClassification;
  readonly description?: string;
}

/** Something a connector offers: an endpoint, a table, a sheet, a tool. */
export interface ConnectorOperation {
  readonly name: string;
  readonly access: ActionAccess;
  readonly inputs: readonly ConnectorField[];
  readonly outputs: readonly ConnectorField[];
  readonly description?: string;
}

export interface ConnectorCall {
  readonly operation: string;
  readonly access: ActionAccess;
  readonly params: JsonObject;
  /** Sent to the system when it supports one. */
  readonly idempotencyKey?: string;
  /** The caller's credential for this system. The adapter sends it only to the connector's own location. */
  readonly delegated?: DelegatedCredential;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ConnectorResult {
  readonly data: JsonValue;
  /** The result was cut at the size cap. */
  readonly truncated: boolean;
}

export interface ConnectorHealth {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly checkedAt: IsoTimestamp;
  readonly detail?: string;
}

/** Talks to one kind of system. Stateless: the definition arrives with every call. */
export interface ConnectorAdapter {
  readonly kind: string;
  readonly supportsWrite: boolean;
  health(scope: TenantScope, connector: ConnectorDef): Promise<ConnectorHealth>;
  discover(scope: TenantScope, connector: ConnectorDef): Promise<readonly ConnectorOperation[]>;
  invoke(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<ConnectorResult>;
}
