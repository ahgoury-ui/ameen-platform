# Kernel

`@ameen/kernel` is the bottom layer: contracts, port interfaces, errors, the tenant context, the crypto registry and the boot configuration schema. It does no I/O and has no dependencies. Everything is imported from `@ameen/kernel`; there are no subpaths. Reasons for the choices: [0004](../decisions/0004-kernel-contracts-and-scopes.md), [0005](../decisions/0005-crypto-registry.md).

## Errors

Throw `new PlatformError(ErrorCodes.X, 'internal detail', { cause, details })`. Only `error.toPublic()` (`{ code, message, retryable }`) may reach a client; the message is fixed wording per code. `JSON.stringify` of an error gives the public form. Wrap unknown failures with `toPlatformError`. The codes are a stored contract and are pinned by a test. `outcome_unknown` is for something that changes data and ended without anyone saying whether it took effect: it is not retryable and its wording tells the caller to check first.

## Tenant scope

```ts
await withTenant(tenant, async () => {
  const scope = currentTenantScope();
  await storage.kv.set(scope, 'sessions', sessionId, state);
});
```

- Every tenant-data port method takes a `TenantScope` first. Adapters read the tenant with `tenantIdOf(scope)`, which also refuses a scope of another tenant inside a flow.
- `currentTenant()`, `currentTenantScope()` and `currentTenantContext()` throw `tenant_missing` outside `withTenant`.
- Code that starts work for a tenant outside a flow (a worker that leased a job) calls `tenantScope(tenantId)` or, better, `withTenant`.
- Inside a flow, another tenant's scope and the platform scope are refused with `tenant_scope_violation`, whether asked for there or obtained earlier.
- The tenant seen inside a flow is a deep, frozen copy taken at its start.
- **Streams and stored callbacks must be bound.** An async iterator runs in the context of whoever calls `next()`. A port method that returns an `AsyncIterable` wraps it in `bindTenantIterable(...)` before returning; today these are `ModelPort.stream` and `TurnRunnerPort.stream`. A callback kept for later (listener, timer) is wrapped in `bindTenantContext(...)`.
- `platformScope()` opens `PlatformStoragePort` only: tenant registry, tenant directory, cross-tenant job leases (without payloads; read the job with `jobs.claimed(scope, lease)` inside the tenant's flow), change notices, migrations.

## Contracts

| Contract | What it is |
|---|---|
| `Tenant` | Id, mode (`demo` or `live`), status, residency, autonomy ceiling, locales, packs, privacy |
| `TurnRequest`, `TurnResponse`, `TurnEvent` | One message in and its answer: customer, principal, session, channel, locale, UI payloads, citations, disclosure, confirmation |
| `Principal`, `DelegatedCredential` | The authenticated caller, with a token that can be exchanged so a downstream call runs as them; tokens are `SecretValue`s |
| `UiPayload` | A registered component with props, a text fallback and actions |
| `ActionDef` | An action: slots, read or write, risk tier, `minStrategyLevel` (floor) and `maxAutonomy` (ceiling), masking, data classification. A slot with `bind: 'customer.id'` names whose data the action touches: the action gateway sets it from the authenticated customer |
| `ActionBinding` | How an action runs for a tenant: executor target, mappings, approval, secrets by reference |
| `PolicyDecision`, `PolicyRequest` | allow, deny, confirm, step_up or escalate, with policy version and reasons |
| `ReceiptBody`, `Receipt` | The signed record of a request for an action. `stage` names the step that settled it; action, policy and execution data are present exactly when that step was reached. Past a `confirm` decision the confirmation proof is required; an answer whose token matches nothing is a `token` receipt with only the token's digest |
| `Citation`, `ActorRef`, `CustomerRef`, `ChannelRef`, `ResidencyPolicy` | Shared parts |

Helpers: `canonicalJson` (the text every hash and signature over structured data is taken over; it refuses what JSON cannot carry faithfully, including array holes), `isRegionAllowed`, `autonomyCeiling` (lowest of several ceilings), `mayInvoke(level, { tenantCeiling, agentCeiling, action })`.

## Ports

| Port | Implemented by | Purpose |
|---|---|---|
| `StoragePort` (`kv`, `documents`, `events`, `jobs`, `vectors`, `blobs`) | store | Tenant data. Event sequences are never reused; `events.bounds` gives the last assigned and the first retained |
| `PlatformStoragePort` | store | Tenant registry and directory, cross-tenant leasing, notices, migrations |
| `ModelPort` | model-gateway | `generate`, `stream`, `embed`; tools, schema output, usage; chosen by task class; `personalValues` for names the caller knows; a tool can declare `personalFields` and `plainFields` |
| `ActionGatewayPort` | action-gateway | Request and confirm an action; both inputs carry the principal of the caller who is present |
| `ActionExecutor`, `ConnectorAdapter` | action-gateway | Carry out a binding; talk to one kind of system |
| `PolicyPort` | policy | Decide; rejects with `unavailable` when the rules cannot be loaded |
| `IdentityPort` | identity | Resolve tenant (the only port method without a scope), authenticate, authorise, exchange a customer token |
| `AuditLedgerPort`, `ConsentPort` | trust | Record entries and receipts; look consent up |
| `PackRegistryPort` | packs | Actions, default bindings and named sections of a tenant's packs |
| `KnowledgePort` | knowledge | Retrieve passages and approved answers |
| `TurnRunnerPort` | agent-runtime | Run or stream a turn |
| `ChannelAdapter` | channels | Channel message to turn and back |
| `SecretsPort` | server adapters | Reference to `SecretValue` |
| `TelemetryPort` | server adapters | Spans, counters, gauges, histograms, logs; only with the names of a closed list ([telemetry](telemetry.md)) |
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
- Keys are chosen by id and algorithm, so a signer's classical and post-quantum keys may share an id.
- `signComposite` / `verifyComposite(…, { require })` give dual signatures for checkpoints. Plain `sign` and `verify` refuse messages starting with `ameen.composite-`.
- `deriveKey` needs a purpose in `info` and binds the target algorithm; `deriveBytes` is plain HKDF. A KEM shared secret must go through `deriveKey` before use.
- `postgresPasswordVerifier(password)` is the one thing beside the registry: what PostgreSQL keeps of a password (SCRAM-SHA-256), so that no statement has the password itself. Printable ASCII only.
- Tokens from an identity provider: `importPublicJwk(jwk, 'RS256' | 'PS256' | 'ES256' | 'EdDSA')` and `fromJoseAlgorithm(header.alg)`, then `verify` with an `allow` list. These three extra algorithms verify only. A provider's key id may be any printable text up to 256 characters; RSA keys must have 2048 to 8192 bits and an odd exponent from 65537 up to 2^32, whether they arrive as JWK or SPKI.
- Ids of the platform's own keys use `A-Z a-z 0-9 . _ : -`, up to 128 characters.
- Use `randomToken()` for anything that grants access, and `constantTimeEqual` to compare secrets.
- The platform is post-quantum-ready where the runtime is; it makes no stronger claim.

## Configuration

```ts
const config = loadConfig(configFromEnv(process.env));   // in server only
```

`loadConfig({})` is a valid offline configuration: memory store, `mock` model provider, no telemetry export, port 8080 on 127.0.0.1. It throws `validation_failed` with every problem and its path in `details.issues`. Unknown keys are refused at every level, and only plain objects are read. Endpoints are http or https URLs without user, password, query or fragment. `environment: production` requires `trust.signingKeyRef`. Secrets are references (`env:NAME`, `file:/path`); further schemes are enabled with `secrets.schemes`.

| Variable | Setting | Default |
|---|---|---|
| `ROLE` | `role`: `all`, `edge`, `worker` | `all` |
| `APP_ENV` | `environment` | `development` |
| `REGION` | `region` | none |
| `HOST`, `PORT`, `SHUTDOWN_GRACE_MS`, `START_TIMEOUT_MS` | `server.*` | `127.0.0.1`, `8080`, `25000`, `120000` |
| `KEEP_ALIVE_MS` | `server.keepAliveMs`: how long a connection on which nothing is asked stays open. Behind a proxy that keeps its connections to the server, longer than the proxy keeps them; otherwise a customer now and then gets an error of the proxy | `5000` |
| `TRUSTED_PROXIES` | `server.trustedProxies` (comma-separated addresses or CIDR ranges, or the word `none`) | empty: no proxy is trusted; production must state it |
| `FORWARDED_HOST` | `server.forwardedHost` (`believe` or `ignore`: whether a named proxy is believed about the host too, by `X-Forwarded-Host`; the one nearest to the server counts). `ignore` behind a proxy that keeps `Host` and hands on an `X-Forwarded-Host` of the client, as the load balancers of clouds do: with it a client could name another tenant's host than the one the proxy let in | `believe` |
| `WIDGET_DIR` | `server.widgetDirectory` | `./apps/widget/dist` |
| `CONSOLE_DIR` | `server.consoleDirectory` | `./apps/console/dist` |
| `SETTINGS_PATH` | `server.settingsPath` ([operator's settings](server.md)) | none |
| `READER_SOCKET` | `server.readerSocket` (the socket of the program that reads documents without a network, [deploy](deploy.md#the-reader-of-documents)) | none: this process starts one of its own for each document. Production must have it, or the next one |
| `READ_WITHOUT_WALLS` | `server.readWithoutWalls` (`refuse` or `accept`: whether production may read documents without that program) | `refuse` |
| `STORE` | `store.kind`: `memory`, `sqlite`, `postgres` | `memory` |
| `STORE_PATH` | `store.path` (required for `sqlite`) | none |
| `STORE_URL_REF` | `store.urlRef` (required for `postgres`) | none |
| `STORE_POOL_SIZE` | `store.poolSize` | `10` |
| `MODEL_PROVIDER`, `MODEL_ENDPOINT`, `MODEL_CREDENTIAL_REF`, `MODEL_REGION` | `model.*` | `mock` |
| `MODEL_FIRST_START` | `model.firstStart` (`ask`, `adopt` or `empty`: what a start without an inventory of models does, see the model gateway guide) | `ask` |
| `MODEL_ROUTES` | `model.routesPath` (file with the model routes; required unless the provider is `mock`) | none |
| `SECRET_SCHEMES` | `secrets.schemes` (comma-separated) | `env,file` |
| `SECRETS_DIR` | `secrets.directory` (where `file:` references are read from) | none |
| `SIGNING_KEY_REF` | `trust.signingKeyRef` (required when `APP_ENV=production`) | none |
| `WRAPPING_KEY_REF` | `keys.wrappingKeyRef` (the key that the keys of tenants are sealed under; required when `APP_ENV=production`) | none |
| `KEYS_DIR` | `keys.directory` (where the keys of tenants are kept; see the guide Keys and sealed data) | none |
| `KEYS_UNSEALED` | `keys.unsealed` (`refuse` or `adopt`: whether a key of a tenant that is not sealed under the wrapping key is taken and sealed) | `refuse` |
| `PACKS_DIR` | `packs.directory` | `./packs` |
| `FRAMEWORKS_DIR` | `evidence.directory` (the tables of laws and standards; without it there are none) | `./frameworks` |
| `PACKS_TRUSTED_KEYS` | `packs.trustedKeysPath` (public keys whose signature on a pack is accepted) | none |
| `TELEMETRY_EXPORTER`, `TELEMETRY_ENDPOINT`, `TELEMETRY_HEADERS_REF`, `TELEMETRY_SERVICE_NAME`, `TELEMETRY_SAMPLE_RATIO`, `LOG_LEVEL` | `telemetry.*` ([telemetry](telemetry.md)) | `none`, –, –, `ameen`, `1`, `info` |
| `LIMIT_REQUEST_BYTES`, `LIMIT_RESULT_BYTES`, `LIMIT_TENANT_REQUESTS_PER_MINUTE`, `LIMIT_CUSTOMER_REQUESTS_PER_MINUTE`, `LIMIT_REQUESTS_IN_FLIGHT`, `LIMIT_TENANT_REQUESTS_IN_FLIGHT`, `LIMIT_TURN_TIMEOUT_MS`, `LIMIT_MODEL_TIMEOUT_MS`, `LIMIT_ACTION_TIMEOUT_MS`, `LIMIT_MAX_TOOL_STEPS` | `limits.*` | `65536`, `262144`, `6000`, `60`, `1000`, `250`, `60000`, `30000`, `15000`, `6` |

Other environment variables are ignored.
