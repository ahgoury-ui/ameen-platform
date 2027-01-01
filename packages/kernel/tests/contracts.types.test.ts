/**
 * Contract type tests. The assertions are checked by the compiler in the typecheck stage of verify
 * (tsconfig.tests.json): a line marked `@ts-expect-error` that stops being an error fails the build,
 * and so does an `Expect<Equal<...>>` that stops holding. Nothing in `compileTimeOnly` ever runs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUTH_LEVELS,
  AUTONOMY_LEVELS,
  BASE_DATA_CLASSIFICATIONS,
  MODEL_TASK_CLASSES,
  POLICY_EFFECTS,
  RISK_TIERS,
  TenantScope,
  cryptoRegistry,
  parseTenantId,
  platformScope,
  tenantScope,
  type ActionBinding,
  type ActionDef,
  type ActionRequest,
  type ChannelAdapter,
  type ConnectorCall,
  type DelegatedCredential,
  type ExecutionRequest,
  type IdentityPort,
  type JobLease,
  type Principal,
  type SecretValue,
  type StreamBounds,
  type TenantHint,
  type TenantJobLease,
  type ActionExecutor,
  type ActionGatewayPort,
  type ActionLookup,
  type TurnTrace,
  type TurnRouteTrace,
  type TurnTracePort,
  type ActionOutcome,
  type ConfirmationSubmission,
  type AuditLedgerPort,
  type AutonomyLevel,
  type BlobStore,
  type Holdings,
  type ConnectorAdapter,
  type ConsentPort,
  type DocumentStore,
  type EventLog,
  type JobQueue,
  type EmbeddingRequest,
  type KeyValueStore,
  type KnowledgePort,
  type ModelPort,
  type ModelRequest,
  type ModelToolDef,
  type PackRegistryPort,
  type PlatformConfig,
  type PlatformScope,
  type PlatformStoragePort,
  type PolicyDecision,
  type PolicyPort,
  type PolicyRequest,
  type Receipt,
  type ReceiptBody,
  type SecretRef,
  type SecretsPort,
  type StoragePort,
  type Tenant,
  type TenantDirectory,
  type TenantId,
  type TenantRegistry,
  type TurnRequest,
  type TurnResponse,
  type TurnRunnerPort,
  type UiPayload,
  type VectorStore,
} from '../src/index.js';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
/** The type of the first parameter of every method of a port. */
type FirstParameters<T> = { [K in keyof T]-?: NonNullable<T[K]> extends (...args: infer P) => unknown ? P[0] : never }[keyof T];
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;
/** `false` when no part of T, down to eight levels, is an X; `boolean` or `true` when some part is. */
type Carries<T, X, Depth extends unknown[] = []> = Depth['length'] extends 8
  ? false
  : T extends X
    ? true
    : T extends string | number | boolean | null | undefined
      ? false
      : T extends readonly (infer U)[]
        ? Carries<U, X, [...Depth, 0]>
        : T extends object
          ? { [K in keyof T]-?: Carries<T[K], X, [...Depth, 0]> }[keyof T]
          : false;

// Rule 8: every method of every tenant-data port takes a TenantScope first, and it is never optional.
export type TenantScopedPorts = [
  Expect<Equal<FirstParameters<KeyValueStore>, TenantScope>>,
  Expect<Equal<FirstParameters<DocumentStore>, TenantScope>>,
  Expect<Equal<FirstParameters<EventLog>, TenantScope>>,
  Expect<Equal<FirstParameters<JobQueue>, TenantScope>>,
  Expect<Equal<FirstParameters<VectorStore>, TenantScope>>,
  Expect<Equal<FirstParameters<BlobStore>, TenantScope>>,
  Expect<Equal<FirstParameters<Holdings>, TenantScope>>,
  Expect<Equal<keyof StoragePort, 'kv' | 'documents' | 'events' | 'jobs' | 'vectors' | 'blobs' | 'holdings'>>,
  Expect<Equal<FirstParameters<ModelPort>, TenantScope>>,
  Expect<Equal<FirstParameters<PolicyPort>, TenantScope>>,
  Expect<Equal<FirstParameters<ActionGatewayPort>, TenantScope>>,
  Expect<Equal<FirstParameters<ActionExecutor>, TenantScope>>,
  Expect<Equal<FirstParameters<ConnectorAdapter>, TenantScope>>,
  Expect<Equal<FirstParameters<KnowledgePort>, TenantScope>>,
  Expect<Equal<FirstParameters<PackRegistryPort>, TenantScope>>,
  Expect<Equal<FirstParameters<ConsentPort>, TenantScope>>,
  Expect<Equal<FirstParameters<TurnRunnerPort>, TenantScope>>,
  Expect<Equal<FirstParameters<Pick<AuditLedgerPort, 'append' | 'writeReceipt' | 'getReceipt'>>, TenantScope>>,
  Expect<Equal<FirstParameters<SecretsPort>, TenantScope | PlatformScope>>,
  Expect<Equal<FirstParameters<ChannelAdapter>, TenantScope>>,
  Expect<Equal<FirstParameters<Omit<IdentityPort, 'resolveTenant'>>, TenantScope>>,
  // The one port method that runs before a tenant is known takes what the caller presented, and nothing else.
  Expect<Equal<Parameters<IdentityPort['resolveTenant']>, [hint: TenantHint]>>,
];

// The cross-tenant surface is separate, narrow, and opened only by a PlatformScope.
export type PlatformScopedPorts = [
  Expect<Equal<FirstParameters<PlatformStoragePort>, PlatformScope>>,
  Expect<Equal<FirstParameters<TenantRegistry>, PlatformScope>>,
  Expect<Equal<FirstParameters<TenantDirectory>, PlatformScope>>,
  Expect<Equal<FirstParameters<Pick<AuditLedgerPort, 'appendPlatform'>>, PlatformScope>>,
  Expect<Equal<keyof PlatformStoragePort, 'tenants' | 'directory' | 'leaseJobs' | 'watch' | 'migrate' | 'ready' | 'close'>>,
];

export type ContractShapes = [
  Expect<Equal<PolicyDecision['effect'], 'allow' | 'deny' | 'confirm' | 'step_up' | 'escalate'>>,
  Expect<Equal<(typeof POLICY_EFFECTS)[number], PolicyDecision['effect']>>,
  // A limit counts a request once across its decisions by this id; it is optional and a text.
  Expect<Equal<PolicyRequest['requestId'], string | undefined>>,
  Expect<Equal<Principal['responsible'], { readonly kind: Principal['kind']; readonly id: string } | undefined>>,
  Expect<Equal<AutonomyLevel, 'L0' | 'L1' | 'L2' | 'L3' | 'L4'>>,
  Expect<Equal<Tenant['mode'], 'demo' | 'live'>>,
  // Whether a tenant is a trial is all that one may leave out.
  Expect<Equal<RequiredKeys<Tenant>, Exclude<keyof Tenant, 'trial'>>>,
  Expect<Equal<Tenant['id'], TenantId>>,
  // No credential can be part of a receipt, at any depth; a turn request can carry one.
  Expect<Equal<Carries<Receipt, SecretValue>, false>>,
  Expect<Equal<Carries<TurnRequest, SecretValue>, boolean>>,
  Expect<Equal<Carries<ActionRequest, SecretValue>, boolean>>,
  Expect<Equal<NonNullable<ExecutionRequest['delegated']>, DelegatedCredential>>,
  Expect<Equal<NonNullable<ConnectorCall['delegated']>, DelegatedCredential>>,
  Expect<Equal<NonNullable<TurnRequest['principal']>, Principal>>,
  Expect<Equal<NonNullable<ActionRequest['principal']>, Principal>>,
  // Every way into the gateway can carry the caller who is present: a request and a confirmation.
  Expect<Equal<NonNullable<ConfirmationSubmission['principal']>, Principal>>,
  Expect<Equal<Carries<ConfirmationSubmission, SecretValue>, boolean>>,
  Expect<Equal<Parameters<ActionGatewayPort['confirm']>[1], ConfirmationSubmission>>,
  Expect<Equal<Parameters<ActionGatewayPort['request']>[1], ActionRequest>>,
  Expect<Equal<keyof ActionGatewayPort, 'request' | 'confirm' | 'lookup' | 'withdraw'>>,
  // Closing a key carries no principal and no customer: it can start nothing.
  Expect<Equal<keyof Parameters<ActionGatewayPort['withdraw']>[1], 'idempotencyKey' | 'actionId' | 'args' | 'actor' | 'sessionId' | 'turnId'>>,
  // A lookup is given a key and nothing that could start or change a request.
  Expect<Equal<keyof Parameters<ActionGatewayPort['lookup']>[1], 'idempotencyKey'>>,
  Expect<Equal<ActionLookup['state'], 'none' | 'received' | 'awaiting_confirmation' | 'in_progress' | 'settled'>>,
  // How a turn was handled holds identifiers and counts: no text of the customer and no result.
  Expect<Equal<keyof TurnTrace, 'turnId' | 'status' | 'strategy' | 'strategyLevel' | 'routes' | 'modelCalls' | 'grounding' | 'guard' | 'resumed'>>,
  Expect<Equal<keyof TurnRouteTrace, 'agent' | 'subAgent' | 'action' | 'decidedBy' | 'ruleId' | 'confidence' | 'outcome' | 'askedSlot'>>,
  Expect<Equal<Parameters<TurnTracePort['trace']>, [scope: TenantScope, sessionId: string, turnId: string]>>,
  Expect<Equal<ActionOutcome['status'], 'executed' | 'confirmation_required' | 'step_up_required' | 'escalated' | 'declined' | 'denied' | 'failed'>>,
  Expect<Equal<NonNullable<Principal['subjectToken']>, SecretValue>>,
  Expect<Equal<StreamBounds, { readonly last: number; readonly firstRetained: number }>>,
  // A cross-tenant lease carries no job content.
  Expect<Equal<keyof TenantJobLease, 'tenantId' | 'lease'>>,
  Expect<Equal<keyof JobLease, 'jobId' | 'queue' | 'leaseToken' | 'leaseExpiresAt'>>,
  Expect<Equal<RequiredKeys<TurnRequest>, 'tenantId' | 'sessionId' | 'customer' | 'channel' | 'locale' | 'input' | 'receivedAt'>>,
  Expect<Equal<TurnResponse['ui'], readonly UiPayload[]>>,
  Expect<Equal<OptionalKeys<TurnResponse>, 'disclosure' | 'confirmation' | 'handoff' | 'error'>>,
  Expect<Equal<RequiredKeys<UiPayload>, 'component' | 'version' | 'props' | 'fallbackText'>>,
  Expect<
    Equal<
      RequiredKeys<ActionDef>,
      'id' | 'version' | 'title' | 'description' | 'access' | 'riskTier' | 'minStrategyLevel' | 'maxAutonomy' | 'slots' | 'confirmation' | 'resultMasking' | 'dataClassification' | 'idempotent'
    >
  >,
  Expect<Equal<ActionDef['access'], 'read' | 'write'>>,
  // The one thing a slot can be bound to: the authenticated customer. The action gateway sets it; a model never does.
  Expect<Equal<ActionDef['slots'][number]['bind'], 'customer.id' | undefined>>,
  Expect<Equal<RequiredKeys<ActionBinding>, 'actionId' | 'version' | 'source' | 'target' | 'argumentMapping' | 'resultMapping' | 'approval' | 'secrets'>>,
  Expect<Equal<ActionBinding['secrets'], Readonly<Record<string, SecretRef>>>>,
  Expect<Equal<ModelRequest['task'], (typeof MODEL_TASK_CLASSES)[number]>>,
  Expect<Equal<ModelRequest['personalValues'], readonly string[] | undefined>>,
  Expect<Equal<EmbeddingRequest['personalValues'], readonly string[] | undefined>>,
  Expect<Equal<ModelToolDef['personalFields'], readonly string[] | undefined>>,
  Expect<Equal<ModelToolDef['plainFields'], readonly string[] | undefined>>,
  Expect<Equal<keyof ModelPort, 'generate' | 'stream' | 'embed'>>,
  Expect<Equal<NonNullable<PlatformConfig['store']['urlRef']>, SecretRef>>,
  Expect<Equal<NonNullable<PlatformConfig['model']['credentialRef']>, SecretRef>>,
];

declare const storage: StoragePort;
declare const platformStorage: PlatformStoragePort;
declare const decision: PolicyDecision;
declare const receiptBody: ReceiptBody;
declare const binding: ActionBinding;

/** Never called: it exists to be type-checked. */
export async function compileTimeOnly(): Promise<void> {
  const scope = tenantScope('demo-shop');
  const platform = platformScope();
  await storage.kv.get(scope, 'namespace', 'key');
  await platformStorage.tenants.list(platform);

  // @ts-expect-error a storage call without a scope does not compile
  await storage.kv.get('namespace', 'key');
  // @ts-expect-error a plain string is not a TenantScope
  await storage.kv.get('demo-shop', 'namespace', 'key');
  // @ts-expect-error a tenant id is not a TenantScope either
  await storage.documents.get(parseTenantId('demo-shop'), 'collection', 'id');
  // @ts-expect-error a look-alike object is not a TenantScope
  await storage.events.read({ tenantId: parseTenantId('demo-shop') }, 'stream');
  // @ts-expect-error a missing scope cannot be passed as undefined
  await storage.jobs.get(undefined, 'job');
  // @ts-expect-error the platform scope does not open tenant data
  await storage.blobs.get(platform, 'key');
  // @ts-expect-error a tenant scope does not open the platform surface
  await platformStorage.tenants.list(scope);
  // @ts-expect-error there is no way to list or read across tenants on the storage port
  await storage.kv.listAll();
  // @ts-expect-error a scope cannot be constructed
  const forged = new TenantScope(parseTenantId('demo-shop'));
  // @ts-expect-error a plain string is not a TenantId
  const id: TenantId = 'demo-shop';
  void [forged, id];

  // PolicyDecision: every effect is handled, or this does not compile.
  switch (decision.effect) {
    case 'allow':
    case 'deny':
      break;
    case 'confirm':
      void decision.confirmation;
      break;
    case 'step_up':
      void decision.requiredAuthLevel;
      break;
    case 'escalate':
      void decision.queue;
      break;
    default: {
      const unreachable: never = decision;
      void unreachable;
    }
  }
  const reason = { code: 'rule.matched' };
  const base = { policyVersion: 'v1', decidedAt: '2026-01-01T00:00:00.000Z' };
  const allow: PolicyDecision = { ...base, effect: 'allow', reasons: [reason] };
  // @ts-expect-error a decision always gives at least one reason
  const silent: PolicyDecision = { ...base, effect: 'deny', reasons: [] };
  // @ts-expect-error a decision always names its policy version
  const unversioned: PolicyDecision = { effect: 'allow', reasons: [reason], decidedAt: base.decidedAt };
  // @ts-expect-error step-up must say which level is required
  const vague: PolicyDecision = { ...base, effect: 'step_up', reasons: [reason] };
  // @ts-expect-error there is no sixth effect
  const invented: PolicyDecision = { ...base, effect: 'maybe', reasons: [reason] };
  void [allow, silent, unversioned, vague, invented];

  // An action states a floor and a ceiling under names that cannot be confused.
  const levels: Pick<ActionDef, 'minStrategyLevel' | 'maxAutonomy'> = { minStrategyLevel: 'L3', maxAutonomy: 'L3' };
  // @ts-expect-error the old single, ambiguous field is gone
  void ({ autonomy: 'L3' } satisfies Partial<ActionDef>);
  void levels;

  // Bindings and configuration hold secret references, never values.
  const referenced: ActionBinding = { ...binding, secrets: { apiKey: 'env:ORDERS_API_KEY' } };
  // @ts-expect-error a secret value is not a reference
  const leaked: ActionBinding = { ...binding, secrets: { apiKey: 'hunter2' } };
  // @ts-expect-error a model request names a task class, never a model
  const named: ModelRequest = { task: 'some-model-name', messages: [] };
  void [referenced, leaked, named];

  // Keys belong to one kind of operation.
  const signing = cryptoRegistry.generateSigningKeyPair('ed25519');
  const kem = cryptoRegistry.generateKemKeyPair('ml-kem-768');
  cryptoRegistry.sign(signing.privateKey, 'message');
  // @ts-expect-error a public key cannot sign
  cryptoRegistry.sign(signing.publicKey, 'message');
  // @ts-expect-error a KEM key cannot sign
  cryptoRegistry.sign(kem.privateKey, 'message');
  // @ts-expect-error a signature key cannot encapsulate
  cryptoRegistry.encapsulate(signing.publicKey);
  // @ts-expect-error an algorithm outside the registry cannot be named
  cryptoRegistry.hash('md5', 'data');
}

test('the vocabularies that contracts and stored records depend on are pinned', () => {
  assert.deepEqual([...POLICY_EFFECTS], ['allow', 'deny', 'confirm', 'step_up', 'escalate']);
  assert.deepEqual([...AUTONOMY_LEVELS], ['L0', 'L1', 'L2', 'L3', 'L4']);
  assert.deepEqual([...RISK_TIERS], ['low', 'medium', 'high', 'critical']);
  assert.deepEqual([...AUTH_LEVELS], ['anonymous', 'identified', 'authenticated', 'step_up']);
  assert.deepEqual([...BASE_DATA_CLASSIFICATIONS], ['public', 'internal', 'personal', 'sensitive', 'secret']);
  assert.deepEqual([...MODEL_TASK_CLASSES], ['classify', 'extract', 'plan', 'compose', 'verify', 'summarise', 'simulate', 'judge']);
  for (const list of [POLICY_EFFECTS, AUTONOMY_LEVELS, RISK_TIERS, AUTH_LEVELS, BASE_DATA_CLASSIFICATIONS, MODEL_TASK_CLASSES]) {
    assert.ok(Object.isFrozen(list));
  }
  assert.equal(typeof compileTimeOnly, 'function');
});
