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

"Removing a tenant filter anywhere fails the suite" is proven by removing each one. `tools/mutate-store-tenant-filters.mjs` covers scope checks, memory partitions, SQL predicates, unique keys (with the matching `ON CONFLICT`) and the predicates in `lease_jobs`. A mutant counts as killed only when a case of the `scope` or `isolation` group fails; SQL that no longer parses is reported as broken, not as killed. It works on a temporary copy of the files git would commit, not on `git archive`, so that it judges uncommitted work too. It is a stage of `verify`, unconditionally: `VERIFY_WITHOUT_STORE=1`, which the tools' own tests use for their small trees, is refused for this repository.

A second class of mutants keeps the filter and applies it after the limit. Such an adapter shows no foreign row, and yet a tenant with few rows gets too few or none next to a tenant with many. The cases in `src/conformance/crowding.ts` exist for this. For vectors the query first ranks and then joins its candidates to the tenant again, so removing the first filter is exactly "ranking before filtering". The memory adapter has no such mutants, because it cannot make the mistake: it takes the tenant's own map before it does anything else.

Left out, because removing them cannot leak: plain indexes (slower, not wrong), and the match between a stream's head and its subscriber, which only triggers a read of the subscriber's own stream.

## Closing

`Lifecycle` in `src/front/` counts the calls a store has accepted. `close` therefore behaves the same on every adapter: no new calls, accepted ones finish within a limit, deliveries and timers end. An adapter only has to be able to break off what is still running when the limit is reached.

## Keys

PostgreSQL text cannot hold NUL, and its index rows are limited to about 2700 bytes. Keys are encoded reversibly (`\0` becomes `\1\1`, `\1` becomes `\1\2`), which keeps order and prefixes, and are limited to 1024 bytes, names to 256. Ill-formed Unicode is refused: two such keys could become the same bytes.

JSON is stored as canonical text, not `jsonb`, which rejects some strings. Filters and sorting use a second column: an index of the top-level primitive fields, each encoded as text whose order is the order of the values. All adapters compare the same encoded text. The cost is that those fields are stored twice.
