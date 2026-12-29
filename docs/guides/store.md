# Store

`@ameen/store` implements the kernel's `StoragePort` (tenant data) and `PlatformStoragePort` (registry, directory, cross-tenant leases, notices, migrations). Reasons for the choices: [0006](../decisions/0006-store-structure-and-tenant-barriers.md), [0007](../decisions/0007-sqlite-driver.md), [0008](../decisions/0008-postgresql-cross-tenant-work.md), [0009](../decisions/0009-store-semantics.md).

## Adapters

```ts
const store = new PostgresStore({ url, poolSize });   // in server only
await store.platform.ready(platformScope());           // rejects with `unavailable` until migrated
await store.storage.kv.set(scope, 'sessions', id, state);
await store.platform.close(platformScope());
```

`close` refuses new calls at once with `unavailable`, lets every call it has accepted finish, ends all subscriptions and watches silently, and then disconnects. After `drainTimeoutMs` (20 s) it gives up what still runs; calls that had not started are refused with `unavailable` and did nothing, and those in progress have one more second to end. A call that fails with "whether it took effect is unknown" means that.

At most `maxWaitingCalls` (5000) calls wait for the database or for each other, on every adapter, and one tenant's calls take at most `tenantShare` (0.25) of these places. More are refused at once with `unavailable`, which is retryable: wait and try again, or slow the producer down. Tenants are served in turn. To start many calls for one tenant, start them in portions.

**SQLite blocks the process.** Its driver is synchronous: while one statement runs, no timer fires and no request is answered. That is usually far less than a millisecond, but a commit on a slow or busy disk can take tens or hundreds of milliseconds. The store lets everything else run between statements.

| | `MemoryStore` | `SqliteStore` | `PostgresStore` |
|---|---|---|---|
| For | Development, tests, offline default | One machine | Production, any number of nodes |
| Data lives | In the object | In one file on a local disk | In the database |
| Driver | None | `node:sqlite`, built in | `pg`, optional dependency, loaded on first use |
| Tenant barrier | A separate map per tenant | Filter in every statement | Filter in every statement, and row-level security |
| Writers | One process | Several processes; one write at a time per file | Concurrent, row locks |
| Changes from other nodes | – | Polling (`pollMs`, 500 ms) | `LISTEN/NOTIFY` as a wake-up; polling (`pollMs`, 1 s) while the listener is down, and every 15 s as a safety net |
| Vectors | Exact, in process | Exact, SQL function | Exact, pgvector when installed, otherwise plain SQL |
| Clock | `clock` option | `clock` option | The database's, unless `clock` is given |

All three pass the same conformance suite, so what follows holds for each.

- **Keys** are any well-formed text: 1 to 1024 bytes, names (namespace, collection, stream, queue) 1 to 256. Order is by Unicode code point.
- **Values** are JSON up to 4 MiB; blobs up to 16 MiB (`limits`). Larger ones are `validation_failed`. Blobs are in the database for now and are checked against their digest when read.
- **Times** given by callers (`runAt`, `retryAt`) need `Z` or an offset such as `+02:00`, and must exist in the calendar.
- **Expired key-value entries** are deleted when their key is read or written, and by a sweep every minute (`sweepMs`) while a store is in use.
- **Pages** hold 100 items by default, 1000 at most. Cursors continue after the last key, so items added or removed meanwhile neither shift nor repeat the rest. `events.read` has no cursor: without `limit` it returns the whole stream, so callers must always pass one.
- **Documents**: `where` compares type and value on top-level fields; a missing field is not `null`. `orderBy` sorts missing, null, booleans, numbers, text; ties are ordered by id in the same direction.
- **Jobs are delivered at least once.** A lease that runs out returns the job, and the first worker may still be running: make handlers idempotent. The old token can no longer extend, complete or fail the job. Oldest first; a redelivered job goes behind those already waiting, and a `runAt` in the past gives no priority. Without `maxAttempts` a job is retried for ever.
- **Finished jobs stay** until `jobs.purge(scope, { createdBefore, queue? })` removes them: those that are done or failed and were created before that time. A queued or leased job is never removed. Trust's retention run calls it for the `jobs` rule ([0012](../decisions/0012-purge-erasure-and-job-retention.md)).
- **An erasure** (`platform.tenants.erase(scope, id, { ifVersion? })`) marks the tenant first, then deletes in many short transactions, and can be made again when it was cut off. From the mark on, whatever still wants to write for the tenant is refused with `not_found`, on every node; the mark goes when a tenant is made under the id again ([0056](../decisions/0056-names-of-holdings-and-erasure.md)).
- **Subscribers** get every later event of a stream in order, once each. **Watchers** get hints: several appends may arrive as one notice with the last sequence.
- **Watchers must be able to start over.** After a database failover, or when a backup replaced a SQLite file, the store cannot say what changed. It then calls `onResync`: read again whatever you derived from the streams you watch. If the database does not say which server it is (some managed services), this happens once a minute. Without `onResync` the store reports `unavailable` to its `onError`. Subscribers need nothing of the kind; they read on by themselves.

  ```ts
  await store.platform.watch(platformScope(), 'config/', onNotice, { onResync: reloadEverything });
  ```
- **How soon**: looks for appended events start at least `lookGapMs` (20 ms, at most 500) apart, and nothing else delays them but the database itself.
- **Vectors**: one length per collection; another length is refused. An emptied collection may take a new length. Vectors of zeros are refused.
- **Order of matches** is the same on every adapter, digit for digit: by the dot product of the stored 32-bit unit vectors, added up in 64 bits, and by id where two are equal. pgvector adds up in 32 bits, so it only preselects: everything within its rounding error of the last place is scored again exactly. Scores are cut to -1 to 1 afterwards, so two matches shown as exactly 1 may be ordered by a difference that is no longer visible.

## Sealing

An adapter made with the option `sealing` (a key service or keys for the store itself, and a list of the document fields that stay readable for finding) seals what the adapter is handed: values, documents, the data of events, payloads of jobs and blobs. Callers of the storage port notice nothing: versions, times to live, lists by prefix and watched streams are as before, and a query by a document field that is not in the list is refused with `validation_failed`. `adapter.keys` gives other modules a keyed digest and a new data key for a tenant, never a key. Without `sealing` an adapter keeps rows as they are given; the server always passes it. What is sealed, what is not, and what the keys mean for backups: [Keys and sealed data](keys.md).

## PostgreSQL: roles

Create once per server, as its administrator. Choose your own login names; `ameen_app` is fixed, because the migrations grant to it.

```sql
CREATE ROLE ameen_app NOLOGIN;                                              -- what the application may do
CREATE ROLE ameen_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '...';       -- runs migrations, owns the tables
CREATE ROLE ameen_service LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '...' IN ROLE ameen_app;   -- the application
CREATE ROLE ameen_backup LOGIN NOSUPERUSER BYPASSRLS PASSWORD '...' IN ROLE pg_read_all_data;   -- sees every row, writes none
CREATE DATABASE ameen OWNER ameen_owner;
\connect ameen
CREATE EXTENSION IF NOT EXISTS vector;                                      -- optional
```

`ameen_backup` is for [backups](deploy.md#backup-and-restore) and for nothing else: keep its password from the server.

The application must connect as `ameen_service`. A superuser, a role with `BYPASSRLS`, or a member of the owner role is refused with `forbidden` before it touches data. After adding the `vector` extension to a running system, restart the nodes: it is looked for once per process.

Row-level security is enabled and forced on every tenant table. Its policy compares `tenant_id` with `app.tenant_id`, which the adapter sets for one transaction only, so a pooled connection carries nothing to its next user. Without the setting nothing is visible and writes are refused. A new tenant table needs `tenant_id` first in its primary key and present in every index, both `ALTER TABLE ... ROW LEVEL SECURITY` statements, the `tenant_isolation` policy and its grants; a test reads the catalogue and fails otherwise.

The client does not wait for ever either: a statement without an answer two seconds after the server's own limit fails with `unavailable`, and its connection is closed and not used again. The connection of the migrator has no such bound, because building an index may take hours; an operator watches it.

A connection pooler in transaction mode works for statements, but does not deliver notifications: changes then arrive with the 15-second safety look. Point the store at the database directly.

## Migrations

```
STORE=postgres STORE_URL_REF=env:OWNER_DATABASE_URL npm run migrate
STORE=sqlite STORE_PATH=./data/ameen.db npm run migrate
```

Files are `packages/store/migrations/<database>/NNNN_name.sql`, with the same versions for both databases. Each runs in a transaction of its own, together with its record, under a lock that nodes starting together take turns on. When one fails, those before it stay applied, and the next run continues with it. The checksum of each is recorded: never edit an applied file, add a new one. There is no way back except a new migration.

During a rollout the previous release runs against the new schema. So a change takes two releases:

1. **expand**: add tables, nullable columns or columns with a default, and indexes. The first line of the file is `-- phase: expand`.
2. **contract**, in a later release, once no node uses the old shape: `-- phase: contract`.

An expand file may contain only what the check knows to be harmless: new tables with their indexes and row-level security switched on; nullable columns or columns with a constant default; `DROP NOT NULL`, `SET DEFAULT`; comments; inserts of constants. Expressions may call only common built-in functions such as `lower`, `coalesce`, `now` or `gen_random_uuid`. Everything else is refused, including what the check has never seen. If a refused statement is right, say why on the line above it, for that one statement:

```sql
-- accept: no release has ever written this column
ALTER TABLE kv ADD CONSTRAINT kv_version CHECK (version > 0);
```

A contract file may in addition drop, rename, tighten, update and delete. These need a reason in both kinds of file:

- policies, and switching row-level security off;
- `GRANT`, `REVOKE`, `ALTER DEFAULT PRIVILEGES`, roles and owners;
- creating, changing or dropping a function, procedure, trigger, rule, operator, cast, aggregate or extension;
- calling any other function, also in a `DEFAULT`, a `CHECK` or an index;
- `DO`, `CALL`, `EXECUTE`, and any statement the check does not know.

A reviewer should read every `-- accept:` line. Outside string literals a file may not contain control characters, invisible characters or unusual blanks; the refusal names the character.

`npm run migrate -- --expand-only` is for a release that stands beside the one that serves ([blue and green](deploy.md#blue-and-green)): when a `contract` migration waits, it applies nothing and says which. So it does when an `expand` file holds a statement accepted with `-- accept:` that does more than grant something or make a function or a policy.

A failure names the migration and the statement, counted from 1: `migrate: internal: migration 0002_x, statement 3: ...`.

**Indexes on existing tables in PostgreSQL** must be built without blocking writes, which cannot happen in a transaction. Put the one statement in its own file, with a second header line:

```sql
-- phase: expand
-- transaction: none
CREATE INDEX CONCURRENTLY kv_by_version ON kv (tenant_id, version);
```

`DROP INDEX CONCURRENTLY IF EXISTS <name>` is the only other statement allowed there. The file is recorded after it has finished. If it fails or the process dies, run the migration again: a half-built (invalid) index of that name is dropped and built anew, and a finished one is only recorded. If an index of that name exists with another definition, the migration stops and shows both: drop or rename the old one, or choose another name. SQLite needs a file with the same version; there an ordinary `CREATE INDEX` does.

## Tests

```
npm run verify            # memory and SQLite; says that PostgreSQL was skipped
npm run test:postgres     # starts pgvector in podman or docker, runs the PostgreSQL tests, removes it
node tools/test-postgres.mjs node tools/verify.mjs    # the whole of verify, with PostgreSQL
```

With a server of your own, set `TEST_POSTGRES_URL` to an administrator's connection string (the tests create databases and the roles `ameen_app`, `ameen_test_owner` and `ameen_test_service`). `REQUIRE_POSTGRES=1` turns its absence into a failure; CI sets both. Without the optional package `pg` the PostgreSQL tests are skipped in the same way. Locally and in CI the server runs with the image's own configuration.

A new adapter registers the suite with its own target:

```ts
for (const { group, name, run } of storeConformance(target)) test(`${group}: ${name}`, run);
```

`npm run test:mutation:store` removes every tenant filter in turn in a temporary copy and requires a tenant boundary case to fail. It also moves each filter behind the `LIMIT` of its query, which shows no foreign row but loses the tenant's own. `-- --only <text>` runs the mutants with that text in their name. It finds filters by their text: `tenantIdOf(scope)`, `assertPlatformScope(scope)`, `data.of(tenantId)` and `tenant_id = $1`, and limited queries by a literal that starts with `SELECT`. Write new ones the same way. `MUTATION_VERBOSE=1` names the case that caught each. For a survivor it prints the number, file, line and text. It does the same for a mutant that was caught only because something did not happen in time: that proves little, because a busy machine looks the same, so write a case that sees a wrong result. A run that could not reach the database proves neither, so it is repeated, twice at most; if the database never answers, the mutant counts as undecided and the check fails.
