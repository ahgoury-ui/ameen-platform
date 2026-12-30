/** What the parts of the action gateway are given, and the contracts between them. */
import type {
  ActionBinding,
  ActionDef,
  ActorRef,
  AuditLedgerPort,
  Clock,
  CryptoRegistry, ErasurePort,
  CustomerRef,
  DecisionFactsPort,
  ExecutorKind,
  IdGenerator,
  IdentityPort,
  JsonObject,
  JsonValue,
  PackRegistryPort,
  PolicyPort,
  Principal,
  RegionTag,
  SecretsPort,
  StoragePort,
  TelemetryPort,
  Tenant,
  TenantScope,
} from '@ameen/kernel';
import type { Wait } from './common.js';

export interface GatewayLimits {
  readonly maxArgumentBytes: number;
  readonly maxTextChars: number;
  /** The mapped result of an action, as canonical JSON in UTF-8 bytes. Also the most a connector reads of an answer. */
  readonly maxResultBytes: number;
  /** Used when the action names no timeout. */
  readonly defaultTimeoutMs: number;
  /** No action runs longer, whatever it declares. */
  readonly maxTimeoutMs: number;
  /** Further attempts of a read that failed for a passing reason. Writes are never repeated. */
  readonly readRetries: number;
  readonly retryDelayMs: number;
  /** How long a confirmation may be answered when the decision does not say. */
  readonly confirmationMs: number;
  readonly maxConfirmationMs: number;
  /** How long a used or expired pending action is kept, so that a late answer is told what it was. */
  readonly pendingGraceMs: number;
  /** How long the outcome of a request is kept under its idempotency key. */
  readonly requestRetentionMs: number;
  /** Failures in a row after which a connector is left alone, and for how long. */
  readonly breakerFailures: number;
  readonly breakerOpenMs: number;
}

export const DEFAULT_LIMITS: GatewayLimits = Object.freeze({
  maxArgumentBytes: 32 * 1024,
  maxTextChars: 4096,
  maxResultBytes: 256 * 1024,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 60_000,
  readRetries: 2,
  retryDelayMs: 200,
  confirmationMs: 10 * 60_000,
  maxConfirmationMs: 24 * 3_600_000,
  pendingGraceMs: 3_600_000,
  requestRetentionMs: 7 * 86_400_000,
  breakerFailures: 5,
  breakerOpenMs: 30_000,
});

/** What an executor is asked to carry out. A superset of the kernel's `ExecutionRequest`. */
export interface ExecutionContext {
  readonly tenant: Tenant;
  readonly action: ActionDef;
  readonly binding: ActionBinding;
  /** The checked arguments of the action. */
  readonly args: JsonObject;
  /** The arguments after the binding's argument mapping: what the system is given. */
  readonly params: JsonObject;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  /** The caller who is present now. Only for exchanging its token; never stored. */
  readonly principal?: Principal;
  /** Derived by the gateway from tenant, request and arguments; sent to systems that take one. */
  readonly idempotencyKey: string;
  readonly timeoutMs: number;
}

/**
 * An execution that is ready to run: the target is known, permitted and reachable as far as can be
 * told without calling it, and its credentials are at hand. Nothing has been sent yet.
 */
export interface PreparedExecution {
  /** What will be called, for the receipt. No credentials, no arguments. */
  readonly target: string;
  readonly region?: RegionTag;
  /** Names the circuit this execution counts towards. */
  readonly circuit?: string;
  run(signal: AbortSignal): Promise<JsonValue>;
  /** Gives back what was opened for the call, where it does not take place after all. */
  release?(): Promise<void>;
}

/**
 * Carries out one kind of binding in two steps, so that everything that can refuse without calling
 * the system does so before the call: such a refusal is recorded at the binding stage, and the
 * record of an execution exists only when something was really started.
 */
export interface StagedExecutor {
  readonly kind: ExecutorKind;
  /**
   * Says that this executor runs a call under the caller's own credential when the binding or what
   * it leads to asks for that, and refuses when it cannot. An executor that does not say so is never
   * given a binding that must run as the caller: the gateway refuses before it is asked.
   */
  readonly runsAsCaller?: true;
  prepare(scope: TenantScope, context: ExecutionContext): Promise<PreparedExecution>;
}

/** Code a pack ships for what cannot be data. Registered by the composition root under the id a binding names. */
/** Finds a hook for a tenant. For hooks that not every tenant may use: what it does not give is `hook_missing`. */
export type HookLookup = (scope: TenantScope, ref: string) => Promise<PackHook | undefined>;
export type PackHook = (scope: TenantScope, input: { readonly action: ActionDef; readonly args: JsonObject; readonly params: JsonObject; readonly actor: ActorRef; readonly customer: CustomerRef; readonly idempotencyKey: string; readonly signal: AbortSignal }) => Promise<JsonValue>;

/** Demonstration data. Answers only for tenants in `demo` mode. */
export interface FixtureSource {
  /** The canned result for an action, or `undefined` when there is none. */
  get(scope: TenantScope, ref: string, operation: string | undefined, args: JsonObject): Promise<JsonValue | undefined>;
}

/** Everything the pipeline works with. Built once by `createActionGateway`. */
export interface Deps {
  readonly storage: Pick<StoragePort, 'kv' | 'documents'>;
  readonly ledger: Pick<AuditLedgerPort, 'writeReceipt' | 'append'>;
  readonly policy: PolicyPort;
  readonly packs: Pick<PackRegistryPort, 'action' | 'defaultBinding'>;
  readonly identity: Pick<IdentityPort, 'authorize' | 'exchangeCustomerToken'> | undefined;
  readonly secrets: SecretsPort | undefined;
  readonly fixtures: FixtureSource | undefined;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  readonly ids: IdGenerator;
  readonly wait: Wait;
  readonly limits: GatewayLimits;
  /** The secret schemes a binding or a connector may name. */
  readonly secretSchemes: readonly string[];
  readonly telemetry: TelemetryPort | undefined;
  readonly erasures: ErasurePort | undefined;
  /** Remembers what policy was asked. Nothing waits for it. */
  readonly facts: DecisionFactsPort | undefined;
}
