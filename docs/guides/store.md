# Store

`@ameen/store` implements the kernel's `StoragePort` (tenant data) and `PlatformStoragePort` (registry, directory, cross-tenant leases, notices, migrations). Reasons for the choices: [0006](../decisions/0006-store-structure-and-tenant-barriers.md), [0007](../decisions/0007-sqlite-driver.md), [0008](../decisions/0008-postgresql-cross-tenant-work.md), [0009](../decisions/0009-store-semantics.md).

## Adapters

```ts
const store = new PostgresStore({ url, poolSize });   // in server only
await store.platform.ready(platformScope());           // rejects with `unavailable` until migrated
await store.storage.kv.set(scope, 'sessions', id, state);
await store.platform.close(platformScope());
```

| | `MemoryStore` | `SqliteStore` | `PostgresStore` |
|---|---|---|---|
| For | Development, tests, offline default | One machine | Production, any number of nodes |
| Data lives | In the object | In one file on a local disk | In the database |
| Driver | None | `node:sqlite`, built in | `pg`, optional dependency, loaded on first use |
| Tenant barrier | A separate map per tenant | Filter in every statement | Filter in every statement, and row-level security |
| Writers | One process | Several processes; one write at a time per file | Concurrent, row locks |
| Changes from other nodes | – | Polling (`pollMs`, 500 ms) | `LISTEN/NOTIFY`; polling (`pollMs`, 1 s) while the listener is down, and every 15 s as a safety net |
| Vectors | Exact, in process | Exact, SQL function | Exact, pgvector when installed, otherwise plain SQL |
| Clock | `clock` option | `clock` option | The database's, unless `clock` is given |

All three pass the same conformance suite, so what follows holds for each.

- **Keys** are any well-formed text: 1 to 1024 bytes, names (namespace, collection, stream, queue) 1 to 256. Order is by Unicode code point.
- **Values** are JSON up to 4 MiB; blobs up to 16 MiB (`limits`). Larger ones are `validation_failed`. Blobs are in the database for now and are checked against their digest when read.
- **Pages** hold 100 items by default, 1000 at most. Cursors continue after the last key, so items added or removed meanwhile neither shift nor repeat the rest. `events.read` has no cursor: without `limit` it returns the whole stream.
- **Documents**: `where` compares type and value on top-level fields; a missing field is not `null`. `orderBy` sorts missing, null, booleans, numbers, text; ties are ordered by id in the same direction.
- **Jobs are delivered at least once.** A lease that runs out returns the job, and the first worker may still be running: make handlers idempotent. The old token can no longer extend, complete or fail the job. Oldest first; a redelivered job goes behind those already waiting, and a `runAt` in the past gives no priority. Without `maxAttempts` a job is retried for ever.
- **Subscribers** get every later event of a stream in order, once each. **Watchers** get hints: several appends may arrive as one notice with the last sequence.
- **Vectors**: one length per collection; another length is refused. An emptied collection may take a new length. Vectors of zeros are refused.

## PostgreSQL: roles

Create once per server, as its administrator. Choose your own login names; `ameen_app` is fixed, because the migrations grant to it.

```sql
CREATE ROLE ameen_app NOLOGIN;                                              -- what the application may do
CREATE ROLE ameen_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '...';       -- runs migrations, owns the tables
CREATE ROLE ameen_service LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '...' IN ROLE ameen_app;   -- the application
CREATE DATABASE ameen OWNER ameen_owner;
\connect ameen
CREATE EXTENSION IF NOT EXISTS vector;                                      -- optional
```

The application must connect as `ameen_service`. A superuser, a role with `BYPASSRLS`, or a member of the owner role is refused with `forbidden` before it touches data. After adding the `vector` extension to a running system, restart the nodes: it is looked for once per process.

Row-level security is enabled and forced on every tenant table. Its policy compares `tenant_id` with `app.tenant_id`, which the adapter sets for one transaction only, so a pooled connection carries nothing to its next user. Without the setting nothing is visible and writes are refused. A new tenant table needs `tenant_id` first in its primary key and present in every index, both `ALTER TABLE ... ROW LEVEL SECURITY` statements, the `tenant_isolation` policy and its grants; a test reads the catalogue and fails otherwise.

A connection pooler in transaction mode works for statements, but does not deliver notifications: changes then arrive with the 15-second safety poll. Point the store at the database directly.

## Migrations

```
STORE=postgres STORE_URL_REF=env:OWNER_DATABASE_URL npm run migrate
STORE=sqlite STORE_PATH=./data/ameen.db npm run migrate
```

Files are `packages/store/migrations/<database>/NNNN_name.sql`, with the same versions for both databases. All pending ones run in one transaction under a lock, so nodes that start together migrate once. The checksum of each is recorded: never edit an applied file, add a new one. There is no way back except a new migration.

During a rollout the previous release runs against the new schema. So a change takes two releases:

1. **expand**: add tables, nullable columns or columns with a default, and indexes. The first line of the file is `-- phase: expand`. `DROP`, `RENAME`, `TRUNCATE`, `DELETE`, `SET NOT NULL`, a type change and `REVOKE` are refused in it.
2. **contract**, in a later release, once no node uses the old shape: `-- phase: contract`.

The check reads statements, not intent: a new constraint that old code violates passes it, and is still wrong in an expand migration.

## Tests

```
npm run verify            # memory and SQLite; says that PostgreSQL was skipped
npm run test:postgres     # starts pgvector in podman or docker, runs the PostgreSQL tests, removes it
node tools/test-postgres.mjs node tools/verify.mjs    # the whole of verify, with PostgreSQL
```

With a server of your own, set `TEST_POSTGRES_URL` to an administrator's connection string (the tests create databases and the roles `ameen_app`, `ameen_test_owner` and `ameen_test_service`). `REQUIRE_POSTGRES=1` turns its absence into a failure; CI sets both.

A new adapter registers the suite with its own target:

```ts
for (const { group, name, run } of storeConformance(target)) test(`${group}: ${name}`, run);
```

`npm run test:mutation:store` removes every tenant filter in turn in a temporary copy and requires a tenant boundary case to fail. It finds filters by their text: `tenantIdOf(scope)`, `assertPlatformScope(scope)`, `data.of(tenantId)` and `tenant_id = $1`. Write new ones the same way. `MUTATION_VERBOSE=1` names the case that caught each.
