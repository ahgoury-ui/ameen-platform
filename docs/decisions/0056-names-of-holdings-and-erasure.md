# 0056 — The store can name what a tenant holds, and erase it

Date: 2026-12-25. Work package: WP10.

**Context.** 0009 left one gap: namespaces, collections, streams, queues and vector collections could not be enumerated, so nothing could prove that an export was complete or that a wipe left nothing.

**Decision.**

- `StoragePort.holdings.list(scope, kind, { prefix, limit, cursor })` names the groups in use, in code point order and in pages. It takes a tenant scope like every other method. An expired entry puts no namespace in use; a stream whose events were all trimmed stays listed, because its numbers go on.
- `PlatformStoragePort.tenants.erase(scope, tenantId, { ifVersion? })` marks the tenant as being erased, deletes its rows in batches of a bounded size, each a transaction of its own, then the directory keys that lead to it, then its entry. Each step can be repeated, so a call that was interrupted is made again; when two run at once, the one that is outlived by the other ends with `conflict`.
- **Nothing is written for a tenant that is marked.** On PostgreSQL every transaction that writes for a tenant takes a shared advisory lock and then looks for the mark; the erasure takes the same lock alone when it sets the mark, so it waits for the writers that began before it, and those that begin later are refused (`enter_tenant`, migration `0002`). SQLite and memory have one writer and look for the mark. Binding a host or an issuer to a marked tenant is refused too. The mark goes when a tenant is made under the id.
- Erasure is on the platform port because the registry and the directory are. It decides nothing: the platform's change kind `platform.tenant.erase` (0060) asks for two people and writes the record on the platform ledger first, because the tenant's own ledger goes with the tenant.
- Every new filter is written in the form the mutation tool finds; the cases are in the groups `scope` and `isolation`.

**Consequences.** Every write takes one more statement on PostgreSQL. While an erasure runs, part of the tenant is gone and part is not; nobody can read it as a tenant by then, because the caller closes it first. The mark stays after the erasure: an id and a random value, in a table that only the platform's scope writes.
