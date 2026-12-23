# 0004 — Kernel: scopes, ports, configuration and defaults

Date: 2026-12-23, revised 2026-12-24 after review. Work package: WP01.

## Tenant scope is a capability object, not a string

Rule 8 says an unscoped storage call must be impossible to express. `TenantScope` is a class with a private field and a guarded constructor, so TypeScript treats it nominally (a string, a tenant id or a look-alike object does not compile) and `tenantIdOf(scope)` rejects at run time anything that was cast into place. It cannot be spread, cloned or revived from JSON. Inside a tenant flow `tenantIdOf` also rejects a real scope of any other tenant, and `assertPlatformScope` rejects the platform scope, so a scope obtained before the flow began, or kept in a variable, cannot be used to reach across from it. Adapters must read the tenant with `tenantIdOf`, never `scope.tenantId`; the WP02 conformance suite should pass a forged scope to every method.

A scope comes from two places only: the tenant context (`currentTenantScope()`), or `tenantScope(id)` for code that starts work for a tenant (a job worker, tenant resolution). Outside a tenant flow `tenantScope(id)` accepts any valid id: the type makes an unscoped call impossible, it does not make the caller prove a right to the tenant. That proof is identity's job (WP04).

## One flow, one tenant

`withTenant(tenant, fn)` uses `AsyncLocalStorage`. Reading the context outside it throws `tenant_missing`. Inside a flow:

- `withTenant` for the same tenant runs `fn` in the existing context and keeps the outer snapshot;
- `withTenant` or `tenantScope` for a different tenant throws `tenant_scope_violation`;
- `platformScope()` throws `tenant_scope_violation`;
- `tenantIdOf` and `assertPlatformScope` refuse a scope that is not the flow's own, wherever it came from.

The tenant in the context is a deep, frozen copy: changing the original record during the flow changes nothing inside it.

Code running in a tenant flow has no way to leave it. Platform work (workers, watchers, migrations) is started by the composition root outside any flow. If a later package needs to start platform work from inside a tenant request, it enqueues a job. The legitimate platform sequences stay expressible because they happen outside a flow: resolve the tenant of a request and then enter its flow; lease jobs for any tenant and then enter each job's tenant flow.

### Async iterables and stored callbacks must be bound

`AsyncLocalStorage` follows calls and awaits. It does not follow an async iterator: a generator's body runs in the context of whoever calls `next()`. A stream created for tenant A and consumed outside any flow would see no tenant, and consumed inside tenant B's flow would see B. So:

- `bindTenantIterable(iterable)` ties an async iterable to the context in force when it is called, and `bindTenantContext(fn)` does the same for a callback kept for later (a listener, a timer).
- **Every port method that returns an `AsyncIterable` must return a bound one.** Today these are `ModelPort.stream` and `TurnRunnerPort.stream`; a test lists them mechanically. The conformance suites of the packages that implement them (WP05, WP08) must consume a stream outside the flow and inside another tenant's flow.
- Something bound where there is no tenant runs with no tenant, also when called from inside a flow. That is how platform code keeps a listener from picking up whichever tenant happens to trigger it. It is not a way out for tenant code: a tenant flow cannot create such a binding.

## A separate, narrow platform surface

Four things have no single tenant: the tenant registry, finding the tenant of a credential or host before it is known, leasing jobs for any tenant, and migrations. They are on `PlatformStoragePort`, which takes a `PlatformScope`. It returns the registry, tenant ids, job leases without payloads and payload-free change notices; never tenant data. A worker takes a lease there, enters the tenant's flow and reads the job with `jobs.claimed(scope, lease)`. `StoragePort` has no nullable tenant and no cross-tenant method.

## Ports added beyond the work package list

Packages of one layer may not import each other (0001), so each ability they share needs a port: `AuditLedgerPort` and `ConsentPort` (trust), `PackRegistryPort` (packs), `KnowledgePort`, `ActionGatewayPort`, `TurnRunnerPort` (so `evals` can drive `agent-runtime`), and `PlatformStoragePort`. `ActionGatewayPort` is not forced by the layer rule (the runtime is above the gateway); it is defined here because it is the contract WP06 and WP08 are built against separately.

Each port is the minimum another package calls. What the owning package offers to layers above it (reading the ledger, recording consent, ingesting knowledge, pack loading) is its own interface.

## No dependency for configuration

The boot configuration is about thirty scalar settings in two levels. A table of field specs and a 150-line strict reader cover it, report every problem with its path, and keep `kernel` free of runtime dependencies. `ajv` stays available for what needs real JSON Schema: pack manifests (WP07), action arguments (WP06), structured model output (WP05).

Secrets are references, checked by shape: `scheme:locator` with the scheme in `secrets.schemes` (default `env`, `file`). A connection string or a key therefore fails validation, and the error never repeats the value. The kernel names no secret manager; WP05 adds adapters and deployments list their schemes.

Only plain objects are read, at every level: a `Map`, a class instance or an object with inherited keys is refused instead of being read as empty or as having settings nobody wrote.

An endpoint (`model.endpoint`, `telemetry.endpoint`) is parsed as a URL and must be http or https with no user, password, query or fragment, because each of those is a place where a key ends up. Provider parameters get their own non-secret settings when WP05 needs them.

`environment: production` requires `trust.signingKeyRef`. A key made at start would sign receipts that no other node, and no later process, could verify.

`configFromEnv` reads only documented variable names, so unknown environment variables cannot be rejected (the environment is full of unrelated ones). Unknown keys are rejected in the configuration object at every level.

## Defaults that live in the kernel

`systemClock` and `createIdGenerator()` are in the kernel although the kernel defines only interfaces for everything else. Neither is an adapter to something outside the process, and every package needs them from its first test. Identifiers take their random bits from the crypto registry. `createManualClock` is provided for the same reason: same-layer packages cannot share a test helper.

## Generic vocabulary

Region tags and data classifications are free-form names matched by equality. The kernel lists five generic classifications (`public`, `internal`, `personal`, `sensitive`, `secret`); packs define the rest, including the one the architecture names for the fourth industry. A restricting residency policy refuses a target with no region tag.

## Contracts shaped by what later packages must not get wrong

- **Receipts name the stage that settled the request** (`resolution`, `validation`, `precondition`, `policy`, `confirmation`, `binding`, `execution`) as a discriminated union. Action metadata exists exactly when the action was found, the policy block exactly when policy ran, the execution block exactly when an executor was started. A refusal for an unknown action or a missing consent therefore cannot carry an invented policy decision in signed evidence. Error codes in receipts are catalogue codes.
- **Calls can run as the customer.** `Principal` carries the caller's token as a `SecretValue` (`subjectToken`), which prints and serialises as `[secret]`. The principal travels `TurnRequest` → `ActionRequest`; the gateway exchanges the token through `IdentityPort.exchangeCustomerToken` and passes the resulting `DelegatedCredential` in `ExecutionRequest.delegated` and `ConnectorCall.delegated`, beside the connector's own `credentialRef`. A type test proves that no receipt can contain a `SecretValue`. A principal that was stored has lost its token and cannot be exchanged: a resumed turn that needs one must refuse with `credential_missing`.
- **An action states a floor and a ceiling.** `minStrategyLevel` is the lowest strategy level that may invoke it; `maxAutonomy` is the highest at which it may ever run. `autonomyCeiling` combines ceilings only. `mayInvoke(level, { tenantCeiling, agentCeiling, action })` is the one place the combination is computed, and all three limits are required.
- **Event sequences are never reused.** `EventLog.bounds` returns the last sequence ever assigned and the first one still retained, so a verifier can tell a retention purge (the gap is below `firstRetained`) from truncation or deletion (a gap anywhere else, or a `last` that went down).

## Left to later packages

- Transactions across stores, streaming blobs and keyword search are not on `StoragePort`. Single-use tokens and idempotency keys use `ifVersion: 0`; ledgers use `expectedSequence`. WP02 or WP12 extend the port if they need more.
- The tenant context carries the tenant and its scope only. Actor, turn and trace identifiers travel in requests; WP15 may add them to the context for telemetry.
- Erasing a tenant (WP16) and a key-service port for wrapping tenant keys (WP16) are not defined.
- Contracts have types but no JSON Schemas; the package that accepts one from outside validates it.
