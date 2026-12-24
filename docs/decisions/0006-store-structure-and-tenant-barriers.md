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

A kill must not depend on luck. The run names each survivor with its file, line and changed text, and each mutant that only a time-out caught. It must also not depend on the order in which a database happens to return rows: `SELECT … LIMIT 1` without an order, used to see whether a tenant holds any vector, was once checked for one tenant only, and that check passed or failed with the physical place of the rows. Such a case asks for both tenants, so that whichever row comes first, one of them gets a wrong answer.

Left out, because removing them cannot leak: plain indexes (slower, not wrong), and the match between a stream's head and its subscriber, which only triggers a read of the subscriber's own stream.

## Closing

`Lifecycle` in `src/front/` counts the calls a store has accepted. `close` therefore behaves the same on every adapter: no new calls, accepted ones finish within a limit, deliveries and timers end. An adapter only has to be able to break off what is still running when the limit is reached: calls that have not started are refused, and those in progress get one more second to report how they ended.

## Waiting calls

SQLite and the memory adapter do one piece of work at a time and need no I/O for it. A chain of promises that settle without I/O starves timers and sockets until it is empty: with 150 queued durable appends, `close` once took a minute although it was given 100 ms. So both use one queue (`src/front/queue.ts`) that lets the event loop go round once whenever 5 ms of work have passed since the last time; SQLite also does so between the statements of one transaction. That is measured, not a delay per call, so a short queue pays nothing. A round takes two immediates: the first may still run before the timers that are due.

**The limit that remains: one synchronous SQLite statement blocks the whole process while it runs, and nothing can interrupt it.** Usually that is well under a millisecond. On a busy disk a single `COMMIT` was measured at 30 to 630 ms, even with `synchronous = OFF`, because it writes to the file, and with the default (`FULL`) every commit also waits for the disk. The conformance case therefore compares the time in which no timer fired with the longest single call, not with a fixed number. Where such pauses matter, use PostgreSQL.

Every adapter refuses a call at once with `unavailable` (retryable) when `maxWaitingCalls` others are waiting already, by default 5000. Waiting has a price in memory and time, and a caller that is told early can slow down. PostgreSQL also limits the time a call waits for a connection.

One tenant may take only a part of that room (`tenantShare`, a quarter), and tenants are served in turn, each in the order of its own calls (`src/front/waiting.ts`). So a flood from one tenant refuses and delays its own calls; a call of another waits behind one of the flood, not behind all. Work for the platform, including the store's own looks and sweeps, has a turn and a share of its own.

This is a backstop inside one process, not a rate limit. It counts waiting calls and not what they cost; four tenants that flood at once can still fill the room; and calls that already run keep their connections until they end or time out. Limits per tenant over time, agreed with the tenant and enforced before work reaches the store, belong to WP09.

## Keys

PostgreSQL text cannot hold NUL, and its index rows are limited to about 2700 bytes. Keys are encoded reversibly (`\0` becomes `\1\1`, `\1` becomes `\1\2`), which keeps order and prefixes, and are limited to 1024 bytes, names to 256. Ill-formed Unicode is refused: two such keys could become the same bytes.

JSON is stored as canonical text, not `jsonb`, which rejects some strings. Filters and sorting use a second column: an index of the top-level primitive fields, each encoded as text whose order is the order of the values. All adapters compare the same encoded text. The cost is that those fields are stored twice.
