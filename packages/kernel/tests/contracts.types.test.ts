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
  type ErrorCode,
  type ExecutionRequest,
  type IdentityPort,
  type JobLease,
  type Principal,
  type ReceiptAction,
  type ReceiptExecution,
  type SecretValue,
  type StreamBounds,
  type TenantHint,
  type TenantJobLease,
  type ActionExecutor,
  type ActionGatewayPort,
  type AuditLedgerPort,
  type AutonomyLevel,
  type BlobStore,
  type ConnectorAdapter,
  type ConsentPort,
  type Digest,
  type DocumentStore,
  type EventLog,
  type JobQueue,
  type KeyValueStore,
  type KnowledgePort,
  type ModelPort,
  type ModelRequest,
  type PackRegistryPort,
  type PlatformConfig,
  type PlatformScope,
  type PlatformStoragePort,
  type PolicyDecision,
  type PolicyPort,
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
/** The receipt variants of the given stages. */
type At<S extends ReceiptBody['stage']> = Extract<ReceiptBody, { stage: S }>;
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
  Expect<Equal<keyof StoragePort, 'kv' | 'documents' | 'events' | 'jobs' | 'vectors' | 'blobs'>>,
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
  Expect<Equal<AutonomyLevel, 'L0' | 'L1' | 'L2' | 'L3' | 'L4'>>,
  Expect<Equal<Tenant['mode'], 'demo' | 'live'>>,
  Expect<Equal<RequiredKeys<Tenant>, keyof Tenant>>,
  Expect<Equal<Tenant['id'], TenantId>>,
  // Receipts: what every stage states, and what each stage adds. See also the cases in compileTimeOnly.
  Expect<Equal<ReceiptBody['stage'], 'resolution' | 'validation' | 'precondition' | 'policy' | 'confirmation' | 'binding' | 'execution'>>,
  Expect<Equal<ReceiptBody['outcome'], 'refused' | 'awaiting_confirmation' | 'step_up_required' | 'escalated' | 'executed' | 'failed'>>,
  Expect<Equal<ReceiptBody['argumentHash'], Digest>>,
  Expect<Equal<ReceiptBody['tenantId'], TenantId>>,
  Expect<Equal<Exclude<keyof Receipt, keyof ReceiptBody>, 'signature'>>,
  // Policy data exists exactly from the policy stage on; action data exactly once the action was found.
  Expect<Equal<At<'resolution'>['policy'] | At<'validation'>['policy'] | At<'precondition'>['policy'], undefined>>,
  Expect<Equal<At<'resolution'>['action'], undefined>>,
  Expect<Equal<At<'validation' | 'precondition' | 'policy' | 'confirmation' | 'binding' | 'execution'>['action'], ReceiptAction>>,
  Expect<Equal<At<'policy'>['policy']['effect'], 'deny' | 'confirm' | 'step_up' | 'escalate'>>,
  Expect<Equal<At<'binding' | 'execution'>['policy']['effect'], 'allow' | 'confirm'>>,
  Expect<Equal<At<'resolution' | 'validation' | 'precondition' | 'policy' | 'confirmation' | 'binding'>['execution'], undefined>>,
  Expect<Equal<At<'execution'>['execution'], ReceiptExecution>>,
  Expect<Equal<Extract<ReceiptBody, { outcome: 'executed' }>['resultHash'], Digest>>,
  Expect<Equal<Extract<ReceiptBody, { outcome: 'executed' }>['errorCode'], undefined>>,
  Expect<Equal<Exclude<ReceiptBody, { outcome: 'executed' }>['resultHash'], undefined>>,
  Expect<Equal<Extract<ReceiptBody, { outcome: 'refused' | 'failed' }>['errorCode'], ErrorCode>>,
  // No credential can be part of a receipt, at any depth; a turn request can carry one.
  Expect<Equal<Carries<Receipt, SecretValue>, false>>,
  Expect<Equal<Carries<TurnRequest, SecretValue>, boolean>>,
  Expect<Equal<Carries<ActionRequest, SecretValue>, boolean>>,
  Expect<Equal<NonNullable<ExecutionRequest['delegated']>, DelegatedCredential>>,
  Expect<Equal<NonNullable<ConnectorCall['delegated']>, DelegatedCredential>>,
  Expect<Equal<NonNullable<TurnRequest['principal']>, Principal>>,
  Expect<Equal<NonNullable<ActionRequest['principal']>, Principal>>,
  Expect<Equal<NonNullable<Principal['subjectToken']>, SecretValue>>,
  Expect<Equal<StreamBounds, { readonly last: number; readonly firstRetained: number }>>,
  // A cross-tenant lease carries no job content.
  Expect<Equal<keyof TenantJobLease, 'tenantId' | 'lease'>>,
  Expect<Equal<keyof JobLease, 'jobId' | 'queue' | 'leaseToken' | 'leaseExpiresAt'>>,
  Expect<Equal<RequiredKeys<TurnRequest>, 'tenantId' | 'sessionId' | 'customer' | 'channel' | 'locale' | 'input' | 'receivedAt'>>,
  Expect<Equal<TurnResponse['ui'], readonly UiPayload[]>>,
  Expect<Equal<OptionalKeys<TurnResponse>, 'disclosure' | 'confirmation' | 'error'>>,
  Expect<Equal<RequiredKeys<UiPayload>, 'component' | 'version' | 'props' | 'fallbackText'>>,
  Expect<
    Equal<
      RequiredKeys<ActionDef>,
      'id' | 'version' | 'title' | 'description' | 'access' | 'riskTier' | 'minStrategyLevel' | 'maxAutonomy' | 'slots' | 'confirmation' | 'resultMasking' | 'dataClassification' | 'idempotent'
    >
  >,
  Expect<Equal<ActionDef['access'], 'read' | 'write'>>,
  Expect<Equal<RequiredKeys<ActionBinding>, 'actionId' | 'version' | 'source' | 'target' | 'argumentMapping' | 'resultMapping' | 'approval' | 'secrets'>>,
  Expect<Equal<ActionBinding['secrets'], Readonly<Record<string, SecretRef>>>>,
  Expect<Equal<ModelRequest['task'], (typeof MODEL_TASK_CLASSES)[number]>>,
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

  // Receipt: the body alone is not a receipt, and a body cannot leave out what it must state.
  // @ts-expect-error a receipt needs its signature
  const unsigned: Receipt = receiptBody;
  const { argumentHash, ...withoutHash } = receiptBody;
  // @ts-expect-error a receipt body needs the argument hash
  const hashless: ReceiptBody = withoutHash;
  // @ts-expect-error a hash is an algorithm-tagged value, not bare text
  const bare: ReceiptBody = { ...receiptBody, argumentHash: 'ba7816bf' };
  void [unsigned, argumentHash, hashless, bare];

  // Receipt: a stage states exactly what had happened by then. Nobody can invent a policy decision.
  const common = {
    id: 'rcpt_1',
    schemaVersion: 1,
    tenantId: parseTenantId('demo-shop'),
    actor: { kind: 'customer', id: 'c1' },
    sessionId: 's1',
    turnId: 't1',
    requestedActionId: 'orders.cancel',
    argumentHash: cryptoRegistry.hash('sha-256', '{}'),
    timings: { requestedAt: base.decidedAt, recordedAt: base.decidedAt, durationMs: 1 },
  } as const;
  const action = { id: 'orders.cancel', version: '1', access: 'write', riskTier: 'high' } as const;
  const policy = { version: 'v1', reasons: [reason], decidedAt: base.decidedAt } as const;
  const execution = { kind: 'connector', target: 'orders', bindingSource: 'tenant', bindingVersion: '1', startedAt: base.decidedAt, finishedAt: base.decidedAt } as const;
  const resultHash = common.argumentHash;
  const unknownAction: ReceiptBody = { ...common, stage: 'resolution', outcome: 'refused', errorCode: 'not_found' };
  const badArguments: ReceiptBody = { ...common, stage: 'validation', outcome: 'refused', errorCode: 'validation_failed', action };
  const noConsent: ReceiptBody = { ...common, stage: 'precondition', outcome: 'refused', errorCode: 'consent_missing', action };
  const denied: ReceiptBody = { ...common, stage: 'policy', outcome: 'refused', errorCode: 'policy_denied', action, policy: { ...policy, effect: 'deny' } };
  const waiting: ReceiptBody = { ...common, stage: 'policy', outcome: 'awaiting_confirmation', action, policy: { ...policy, effect: 'confirm' } };
  const noBinding: ReceiptBody = { ...common, stage: 'binding', outcome: 'refused', errorCode: 'binding_missing', action, policy: { ...policy, effect: 'allow' } };
  const executed: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: { ...policy, effect: 'allow' }, execution, resultHash };
  const failed: ReceiptBody = { ...common, stage: 'execution', outcome: 'failed', errorCode: 'timeout', action, policy: { ...policy, effect: 'confirm' }, execution };
  void [unknownAction, badArguments, noConsent, denied, waiting, noBinding, executed, failed];

  // @ts-expect-error a refusal before policy ran cannot carry a policy decision
  const invented1: ReceiptBody = { ...common, stage: 'validation', outcome: 'refused', errorCode: 'validation_failed', action, policy: { ...policy, effect: 'deny' } };
  // @ts-expect-error an unknown action has no action metadata
  const invented2: ReceiptBody = { ...common, stage: 'resolution', outcome: 'refused', errorCode: 'not_found', action };
  // @ts-expect-error a refusal for a missing binding cannot claim an execution
  const invented3: ReceiptBody = { ...common, stage: 'binding', outcome: 'refused', errorCode: 'binding_missing', action, policy: { ...policy, effect: 'allow' }, execution };
  // @ts-expect-error a policy-stage receipt needs the decision
  const invented4: ReceiptBody = { ...common, stage: 'policy', outcome: 'refused', errorCode: 'policy_denied', action };
  // @ts-expect-error the outcome must match the effect: a denial is not "awaiting confirmation"
  const invented5: ReceiptBody = { ...common, stage: 'policy', outcome: 'awaiting_confirmation', action, policy: { ...policy, effect: 'deny' } };
  // @ts-expect-error nothing executes on a deny
  const invented6: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: { ...policy, effect: 'deny' }, execution, resultHash };
  // @ts-expect-error an executed action states its result hash
  const invented7: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: { ...policy, effect: 'allow' }, execution };
  // @ts-expect-error a refusal names its error code
  const invented8: ReceiptBody = { ...common, stage: 'validation', outcome: 'refused', action };
  // @ts-expect-error the error code is one from the catalogue
  const invented9: ReceiptBody = { ...common, stage: 'resolution', outcome: 'refused', errorCode: 'whatever' };
  // @ts-expect-error a receipt has no place for a credential
  const invented10: ReceiptBody = { ...common, stage: 'resolution', outcome: 'refused', errorCode: 'not_found', delegated: undefined };
  void [invented1, invented2, invented3, invented4, invented5, invented6, invented7, invented8, invented9, invented10];

  // Narrowing on the stage gives the fields of that stage and no others.
  if (receiptBody.stage === 'execution' && receiptBody.outcome === 'executed') void [receiptBody.policy.version, receiptBody.execution.target, receiptBody.resultHash.alg];
  // @ts-expect-error without narrowing, the policy version may not exist
  void receiptBody.policy.version;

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
