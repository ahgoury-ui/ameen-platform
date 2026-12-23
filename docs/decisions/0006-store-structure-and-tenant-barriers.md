# 0006 — Store: one front, small backends, separate tenant barriers

Date: 2026-12-24. Work package: WP02.

## One front, three backends

`src/front/` implements both kernel ports once: it reads the tenant with `tenantIdOf(scope)`, checks arguments, encodes keys, serialises JSON and binds listeners. A backend stores rows for a tenant id and is internal to the package. The rules that must be the same everywhere (limits, refusals, ordering, cursors) therefore exist once, and a forged scope is refused before any adapter code runs.

SQLite and PostgreSQL share their SQL. A `Dialect` holds what differs: row locks, collation, vectors. Parameters are `$1` in both.

The adapters are classes (`MemoryStore`, `SqliteStore`, `PostgresStore`), not factories, because decision 0001 recognises `new` on such a name and lets only `server` use it. They connect on first use.

## Two barriers in PostgreSQL, each proven alone

Every statement names the tenant, and row-level security applies as well. If only both together were tested, either could rot unnoticed. So:

- the whole conformance suite runs a second time with row-level security disabled: the filters hold alone;
- queries without any filter run through the adapter's own connection path: row-level security holds alone;
- the adapter refuses a role that could get around row-level security.

## Mutation run

"Removing a tenant filter anywhere fails the suite" is proven by removing each one. `tools/mutate-store-tenant-filters.mjs` covers scope checks, memory partitions, SQL predicates, unique keys (with the matching `ON CONFLICT`) and the predicates in `lease_jobs`. A mutant counts as killed only when a case of the `scope` or `isolation` group fails; SQL that no longer parses is reported as broken, not as killed. It works on a temporary copy of the files git would commit, not on `git archive`, so that it judges uncommitted work too. It is a stage of `verify`, about a minute without PostgreSQL.

Left out, because removing them cannot leak: plain indexes (slower, not wrong), and the tenant comparison that wakes a subscriber, which only triggers a read of its own tenant's stream.

## Keys

PostgreSQL text cannot hold NUL, and its index rows are limited to about 2700 bytes. Keys are encoded reversibly (`\0` becomes `\1\1`, `\1` becomes `\1\2`), which keeps order and prefixes, and are limited to 1024 bytes, names to 256. Ill-formed Unicode is refused: two such keys could become the same bytes.

JSON is stored as canonical text, not `jsonb`, which rejects some strings. Filters and sorting use a second column: an index of the top-level primitive fields, each encoded as text whose order is the order of the values. All adapters compare the same encoded text. The cost is that those fields are stored twice.
