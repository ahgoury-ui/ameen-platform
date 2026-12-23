# 0004 — Kernel: scopes, ports, configuration and defaults

Date: 2026-12-23. Work package: WP01.

## Tenant scope is a capability object, not a string

Rule 8 says an unscoped storage call must be impossible to express. `TenantScope` is a class with a private field and a guarded constructor, so TypeScript treats it nominally (a string, a tenant id or a look-alike object does not compile) and `tenantIdOf(scope)` rejects at run time anything that was cast into place. It cannot be spread, cloned or revived from JSON. Adapters must read the tenant with `tenantIdOf`, never `scope.tenantId`; the WP02 conformance suite should pass a forged scope to every method.

A scope comes from two places only: the tenant context (`currentTenantScope()`), or `tenantScope(id)` for code that starts work for a tenant (a job worker, tenant resolution). Outside a tenant flow `tenantScope(id)` accepts any valid id: the type makes an unscoped call impossible, it does not make the caller prove a right to the tenant. That proof is identity's job (WP04).

## One flow, one tenant

`withTenant(tenant, fn)` uses `AsyncLocalStorage`. Reading the context outside it throws `tenant_missing`. Inside a flow:

- `withTenant` for the same tenant runs `fn` in the existing context and keeps the outer snapshot;
- `withTenant` or `tenantScope` for a different tenant throws `tenant_scope_violation`;
- `platformScope()` throws `tenant_scope_violation`.

There is deliberately no way to leave a tenant flow. Platform work (workers, watchers, migrations) is started by the composition root outside any flow. If a later package needs to start platform work from inside a tenant request, it enqueues a job.

## A separate, narrow platform surface

Four things have no single tenant: the tenant registry, finding the tenant of a credential or host before it is known, leasing jobs for any tenant, and migrations. They are on `PlatformStoragePort`, which takes a `PlatformScope`. It returns the registry, tenant ids, leased jobs and payload-free change notices; never tenant data. `StoragePort` has no nullable tenant and no cross-tenant method.

## Ports added beyond the work package list

Packages of one layer may not import each other (0001), so each ability they share needs a port: `AuditLedgerPort` and `ConsentPort` (trust), `PackRegistryPort` (packs), `KnowledgePort`, `ActionGatewayPort`, `TurnRunnerPort` (so `evals` can drive `agent-runtime`), and `PlatformStoragePort`. `ActionGatewayPort` is not forced by the layer rule (the runtime is above the gateway); it is defined here because it is the contract WP06 and WP08 are built against separately.

Each port is the minimum another package calls. What the owning package offers to layers above it (reading the ledger, recording consent, ingesting knowledge, pack loading) is its own interface.

## No dependency for configuration

The boot configuration is about thirty scalar settings in two levels. A table of field specs and a 150-line strict reader cover it, report every problem with its path, and keep `kernel` free of runtime dependencies. `ajv` stays available for what needs real JSON Schema: pack manifests (WP07), action arguments (WP06), structured model output (WP05).

Secrets are references, checked by shape: `scheme:locator` with the scheme in `secrets.schemes` (default `env`, `file`). A connection string or a key therefore fails validation, and the error never repeats the value. The kernel names no secret manager; WP05 adds adapters and deployments list their schemes.

`configFromEnv` reads only documented variable names, so unknown environment variables cannot be rejected (the environment is full of unrelated ones). Unknown keys are rejected in the configuration object at every level.

## Defaults that live in the kernel

`systemClock` and `createIdGenerator()` are in the kernel although the kernel defines only interfaces for everything else. Neither is an adapter to something outside the process, and every package needs them from its first test. Identifiers take their random bits from the crypto registry. `createManualClock` is provided for the same reason: same-layer packages cannot share a test helper.

## Generic vocabulary

Region tags and data classifications are free-form names matched by equality. The kernel lists five generic classifications (`public`, `internal`, `personal`, `sensitive`, `secret`); packs define the rest, including the one the architecture names for the fourth industry. A restricting residency policy refuses a target with no region tag.

## Left to later packages

- Transactions across stores, streaming blobs and keyword search are not on `StoragePort`. Single-use tokens and idempotency keys use `ifVersion: 0`; ledgers use `expectedSequence`. WP02 or WP12 extend the port if they need more.
- The tenant context carries the tenant and its scope only. Actor, turn and trace identifiers travel in requests; WP15 may add them to the context for telemetry.
- Erasing a tenant (WP16) and a key-service port for wrapping tenant keys (WP16) are not defined.
- Contracts have types but no JSON Schemas; the package that accepts one from outside validates it.
