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
}

/** The customer's answer to a confirmation request. */
export interface ConfirmationSubmission {
  readonly token: string;
  readonly accepted: boolean;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  readonly sessionId: string;
  readonly turnId: string;
}

/** Every outcome names the receipt that records it. Only `executed` carries a result, already masked. */
export type ActionOutcome =
  | { readonly status: 'executed'; readonly receiptId: string; readonly result: JsonValue }
  | { readonly status: 'confirmation_required'; readonly receiptId: string; readonly confirmation: ConfirmationRequest }
  | { readonly status: 'step_up_required'; readonly receiptId: string; readonly requiredAuthLevel: AuthLevel }
  | { readonly status: 'escalated'; readonly receiptId: string; readonly queue?: string }
  | { readonly status: 'denied'; readonly receiptId: string; readonly reasons: readonly PolicyReason[]; readonly error: PublicError }
  | { readonly status: 'failed'; readonly receiptId: string; readonly error: PublicError };

/**
 * The only path to a business system: validate, decide by policy, confirm, resolve the binding,
 * execute, mask, write the receipt. Refusals are outcomes, not exceptions.
 */
export interface ActionGatewayPort {
  request(scope: TenantScope, request: ActionRequest): Promise<ActionOutcome>;
  confirm(scope: TenantScope, submission: ConfirmationSubmission): Promise<ActionOutcome>;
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
