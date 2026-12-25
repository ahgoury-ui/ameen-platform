# 0056 — The store can name what a tenant holds, and erase it

Date: 2026-12-25. Work package: WP10.

**Context.** 0009 left one gap: namespaces, collections, streams, queues and vector collections could not be enumerated, so nothing could prove that an export was complete or that a wipe left nothing.

**Decision.**

- `StoragePort.holdings.list(scope, kind, { prefix, limit, cursor })` names the groups in use, in code point order and in pages. It takes a tenant scope like every other method. An expired entry puts no namespace in use; a stream whose events were all trimmed stays listed, because its numbers go on.
- `PlatformStoragePort.tenants.erase(scope, tenantId)` deletes the tenant's rows in one transaction, then the directory keys that lead to it, then its entry. Each step can be repeated, so a call that was interrupted is made again.
- Erasure is on the platform port because the registry and the directory are. It decides nothing: the platform's change kind `platform.tenant.erase` (0060) asks for two people and writes the record on the platform ledger first, because the tenant's own ledger goes with the tenant.
- Every new filter is written in the form the mutation tool finds; the cases are in the groups `scope` and `isolation`.

**Consequences.** Erasure in one transaction holds locks for as long as it takes. A tenant with very much data is better erased when little else runs. Work of the tenant that has not ended may write again after the erasure; the caller closes the tenant first.
