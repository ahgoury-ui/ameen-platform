# Kernel

`@ameen/kernel` is the bottom layer: contracts, port interfaces, errors, the tenant context, the crypto registry and the boot configuration schema. It does no I/O and has no dependencies. Everything is imported from `@ameen/kernel`; there are no subpaths. Reasons for the choices: [0004](../decisions/0004-kernel-contracts-and-scopes.md), [0005](../decisions/0005-crypto-registry.md).

## Errors

Throw `new PlatformError(ErrorCodes.X, 'internal detail', { cause, details })`. Only `error.toPublic()` (`{ code, message, retryable }`) may reach a client; the message is fixed wording per code. `JSON.stringify` of an error gives the public form. Wrap unknown failures with `toPlatformError`. The codes are a stored contract and are pinned by a test.

## Tenant scope

```ts
await withTenant(tenant, async () => {
  const scope = currentTenantScope();
  await storage.kv.set(scope, 'sessions', sessionId, state);
});
```

- Every tenant-data port method takes a `TenantScope` first. Adapters read the tenant with `tenantIdOf(scope)`.
- `currentTenant()`, `currentTenantScope()` and `currentTenantContext()` throw `tenant_missing` outside `withTenant`.
- Code that starts work for a tenant outside a flow (a worker that leased a job) calls `tenantScope(tenantId)` or, better, `withTenant`.
- Inside a flow, another tenant's scope and the platform scope are refused with `tenant_scope_violation`.
- `platformScope()` opens `PlatformStoragePort` only: tenant registry, tenant directory, cross-tenant job leasing, change notices, migrations.

## Contracts

| Contract | What it is |
|---|---|
| `Tenant` | Id, mode (`demo` or `live`), status, residency, autonomy ceiling, locales, packs, privacy |
| `TurnRequest`, `TurnResponse`, `TurnEvent` | One message in and its answer: customer, session, channel, locale, UI payloads, citations, disclosure, confirmation |
| `UiPayload` | A registered component with props, a text fallback and actions |
| `ActionDef` | An action: slots, read or write, risk tier, autonomy level, masking, data classification |
| `ActionBinding` | How an action runs for a tenant: executor target, mappings, approval, secrets by reference |
| `PolicyDecision`, `PolicyRequest` | allow, deny, confirm, step_up or escalate, with policy version and reasons |
| `ReceiptBody`, `Receipt` | The signed record of an action |
| `Citation`, `ActorRef`, `CustomerRef`, `ChannelRef`, `ResidencyPolicy` | Shared parts |

Helpers: `canonicalJson` (the text every hash and signature over structured data is taken over), `isRegionAllowed`, `autonomyAllows`, `lowestAutonomy`.

## Ports

| Port | Implemented by | Purpose |
|---|---|---|
| `StoragePort` (`kv`, `documents`, `events`, `jobs`, `vectors`, `blobs`) | store | Tenant data |
| `PlatformStoragePort` | store | Tenant registry and directory, cross-tenant leasing, notices, migrations |
| `ModelPort` | model-gateway | `generate`, `stream`, `embed`; tools, schema output, usage; chosen by task class |
| `ActionGatewayPort` | action-gateway | Request and confirm an action |
| `ActionExecutor`, `ConnectorAdapter` | action-gateway | Carry out a binding; talk to one kind of system |
| `PolicyPort` | policy | Decide |
| `IdentityPort` | identity | Resolve tenant, authenticate, authorise, exchange a customer token |
| `AuditLedgerPort`, `ConsentPort` | trust | Record entries and receipts; look consent up |
| `PackRegistryPort` | packs | Actions, default bindings and named sections of a tenant's packs |
| `KnowledgePort` | knowledge | Retrieve passages and approved answers |
| `TurnRunnerPort` | agent-runtime | Run or stream a turn |
| `ChannelAdapter` | channels | Channel message to turn and back |
| `SecretsPort` | server adapters | Reference to `SecretValue` |
| `TelemetryPort` | server adapters | Spans, counters, histograms, logs |
| `Clock`, `IdGenerator` | kernel defaults | `systemClock`, `createIdGenerator()`, `createManualClock()` |

## Crypto registry

`cryptoRegistry` is the only way to hash, sign, encrypt or draw random bytes. Outputs are JSON objects that name their algorithm; store them as they are.

```ts
const digest = cryptoRegistry.hash('sha-256', canonicalJson(args));
cryptoRegistry.verifyDigest(digest, canonicalJson(args));            // throws integrity_failed

const { privateKey, publicKey } = cryptoRegistry.generateSigningKeyPair('ed25519');
const signature = cryptoRegistry.sign(privateKey, body);
cryptoRegistry.verify(signature, body, [publicKey], { allow: ['ed25519'] });   // throws signature_invalid

const key = cryptoRegistry.generateSecretKey('aes-256-gcm');
const sealed = cryptoRegistry.encrypt(key, text, { aad: `tenant=${tenantId}` });
const plain = cryptoRegistry.decrypt([key], sealed, { aad: `tenant=${tenantId}` });
```

- Checks throw; they never return `false`.
- Pass `allow` wherever a weaker registered algorithm must not be accepted.
- `capabilities()` reports what the runtime can do. ML-DSA-65 and ML-KEM-768 are used when present; otherwise their operations fail with `algorithm_unsupported` and the report carries a notice. Log the notices at start.
- `signComposite` / `verifyComposite(…, { require })` give dual signatures for checkpoints.
- A KEM shared secret must go through `deriveKey` before use.
- Use `randomToken()` for anything that grants access, and `constantTimeEqual` to compare secrets.
- The platform is post-quantum-ready where the runtime is; it makes no stronger claim.

## Configuration

```ts
const config = loadConfig(configFromEnv(process.env));   // in server only
```

`loadConfig({})` is a valid offline configuration: memory store, `mock` model provider, no telemetry export, port 8080 on 127.0.0.1. It throws `validation_failed` with every problem and its path in `details.issues`. Unknown keys are refused at every level. Secrets are references (`env:NAME`, `file:/path`); further schemes are enabled with `secrets.schemes`.

| Variable | Setting | Default |
|---|---|---|
| `ROLE` | `role`: `all`, `edge`, `worker` | `all` |
| `APP_ENV` | `environment` | `development` |
| `REGION` | `region` | none |
| `HOST`, `PORT`, `SHUTDOWN_GRACE_MS` | `server.*` | `127.0.0.1`, `8080`, `25000` |
| `STORE` | `store.kind`: `memory`, `sqlite`, `postgres` | `memory` |
| `STORE_PATH` | `store.path` (required for `sqlite`) | none |
| `STORE_URL_REF` | `store.urlRef` (required for `postgres`) | none |
| `STORE_POOL_SIZE` | `store.poolSize` | `10` |
| `MODEL_PROVIDER`, `MODEL_ENDPOINT`, `MODEL_CREDENTIAL_REF`, `MODEL_REGION` | `model.*` | `mock` |
| `SECRET_SCHEMES` | `secrets.schemes` (comma-separated) | `env,file` |
| `SIGNING_KEY_REF` | `trust.signingKeyRef` | none |
| `PACKS_DIR` | `packs.directory` | `./packs` |
| `TELEMETRY_EXPORTER`, `TELEMETRY_ENDPOINT`, `TELEMETRY_SERVICE_NAME`, `TELEMETRY_SAMPLE_RATIO`, `LOG_LEVEL` | `telemetry.*` | `none`, –, `ameen`, `1`, `info` |
| `LIMIT_REQUEST_BYTES`, `LIMIT_RESULT_BYTES`, `LIMIT_TENANT_REQUESTS_PER_MINUTE`, `LIMIT_CUSTOMER_REQUESTS_PER_MINUTE`, `LIMIT_TURN_TIMEOUT_MS`, `LIMIT_MODEL_TIMEOUT_MS`, `LIMIT_ACTION_TIMEOUT_MS`, `LIMIT_MAX_TOOL_STEPS` | `limits.*` | `65536`, `262144`, `6000`, `60`, `60000`, `30000`, `15000`, `6` |

Other environment variables are ignored.
