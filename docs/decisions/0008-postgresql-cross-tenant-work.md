# 0008 — PostgreSQL: roles, and work that crosses tenants

Date: 2026-12-24. Work package: WP02.

## Context

The application role is bound by row-level security. Some platform operations look across tenants: leasing due jobs of any tenant, finding which streams have grown, and deleting expired entries. Giving the role `BYPASSRLS`, or a second connection with more rights, would remove the barrier for everything else in the process.

## Decision

Four `SECURITY DEFINER` functions owned by the migration role do exactly these. None returns a payload.

| Function | Returns |
|---|---|
| `lease_jobs` | Tenant, job id, queue, token and expiry of each leased job |
| `changed_streams` | Tenant, name and last sequence of streams with given prefixes that grew since a snapshot; for `watch` |
| `stream_heads` | The same for exactly the streams asked for; for subscriptions |
| `sweep_expired` | How many expired entries it deleted |

A fifth function, `server_timeline`, reads no table and runs with the rights of the caller.

PostgreSQL lets everyone execute a new function. The migration takes that away for these and, with `ALTER DEFAULT PRIVILEGES`, for every function the owner role creates later in this database; only `ameen_app` is granted them. A test reads the catalogue. These changes were made in `0001_initial.sql` itself, although an applied file must never be edited: it has not been released, and no database exists outside tests. The same holds for the column `position` described below.

Row-level security is forced on the owner too, so the functions alone would see nothing. Each has a policy for the owner that admits it only while a setting is on, which the function sets and clears in its body. The setting does nothing for the application role, because the policy is not granted to it. (Attaching the setting to the function definition would be neater, but PostgreSQL allows that only to a superuser.)

All refuse to run unless the transaction is a platform one (`app.platform`), and the registry and directory tables carry the same condition. That guards against mistakes in this package, not against an attacker who can run SQL as the application: such a person can set `app.tenant_id` too.

The group role is called `ameen_app` in every installation, because the grants are part of the migration files and those are covered by checksums.

## Notifications are only a wake-up

PostgreSQL has no permissions on notification channels. Any role that can connect to the server's database can send on `ameen_changes` and listen to it. Therefore:

- **Nothing in a notification is believed, or even read.** It makes the node look into the database, and only rows that were read there advance what has been delivered. A forged notification costs a look; looks are at least 20 ms apart and one at a time, so a flood costs little. The gap (`lookGapMs`, at most 500) counts from the start of the last look and nothing lengthens it. An earlier version rested three times as long as the last look had taken; that included waiting for a connection, so one blocked write delayed the next delivery by twelve seconds. A rest is not needed, because a look reads one page at most.
- **Our notifications have an empty payload.** Whoever listens learns when a transaction appended something, and neither the tenant nor the stream.

One look serves all consumers of a node. Subscriptions ask `stream_heads` for their own streams, one key lookup each, so the activity of other tenants costs them nothing. Watches share one `changed_streams` query with their prefixes. The price of the empty payload is that every append anywhere wakes every node that has a consumer.

## What is new since the last look

A look must return each change once, miss none, and cost no more than what changed. The first version read everything appended in the last minute at every wake-up; at 800 appends a second that was 190 rows read for each one reported.

The obvious cursor, "positions greater than the last one read", loses changes. A position is given out while a transaction runs, not when it commits: transaction 10 may still be running when 11 commits and is read, and when 10 commits the cursor is past it. Reading only up to the oldest running transaction is safe, but then one long transaction, anywhere on the server, holds up every notice.

So the cursor is not a number but the snapshot of the previous look (`pg_current_snapshot()`): PostgreSQL's own record of which transactions had ended. Each head in `event_streams` carries the transaction of its last append (`position xid8`). The next look reads the heads whose transaction was **not** visible in the previous snapshot: those numbered from its upper bound on, and those it lists as still running. It runs in one repeatable-read transaction, whose snapshot becomes the next cursor. What one look could not see is therefore exactly what the next one asks for, in whatever order transactions commit. A test holds appends open while later ones are read.

- **Cost.** The index `event_streams_changed (position, stream, tenant_id)` leads with the position, so a look walks only heads that changed since the last one. A watcher of idle streams receives no row, and passes over one index entry for each stream that changed elsewhere, not one for each event or each stream stored. The price is that every append updates one more index.
- **Bounds.** A look reads at most 1000 heads, cut off before the prefixes are compared. If there is more, the cursor remembers the snapshot up to which this report goes and the last row read, and the next look goes on from there at once. Streams that grow meanwhile are left for the next report. A look that hits the statement timeout is repeated with a quarter of the page, down to one row, so it gets through in the end. Subscribers' streams are looked up in portions of the same size.
- **The plan of a page.** The page is only cheap when the database walks the index in its order and stops. Left alone, the planner often did not: it cannot judge the row-level security condition, expects fewer rows than fit the page, and read and sorted everything that had changed, again for each page. With 200,000 changed streams and no statistics a page took 82 ms in the middle and 208 ms at most, and read up to 760,000 rows and index entries. So `changed_streams` switches the other ways off for itself (`enable_seqscan`, `enable_bitmapscan`, `enable_sort`), and `jit` too, because the penalty for what is switched off makes the planner compile every query, at 290 ms each. After that a page took about 5 ms in the middle and 18 ms at most, with one or 4,000 transactions, with and without statistics, and for changes that were still uncommitted at the last look. All of this was measured with PostgreSQL 17, the only version tested. Older ones cannot walk an index in order for a list of transactions, so there the uncommitted ones may cost more.
- **Restored data.** A dump restored into a new cluster brings positions ahead of that cluster's own numbers. They are left out until the stream is appended to there; otherwise every look would report them.
- **Subscriptions** use the same cursor. A subscriber that arrives while a look is running, or whose read failed, reads its stream again after that look, because the cursor has moved past what it might have missed.
- **Nobody there.** When the last consumer leaves, the cursor is dropped. What happens until the next one arrives concerns nobody.

### When the cursor is worth nothing

After a failover to a replica, transaction numbers can be given out again, so a snapshot of the old server says nothing about the new one. The cursor therefore carries the server's timeline. When the timeline differs, or the numbers have gone backwards, the store does not report the past as if it were news; that would be every stream ever stored. Instead:

- the cursor starts from now;
- every subscriber's stream is compared with the last event it got, and it reads on from there, in batches of 200. It misses nothing that the new server has;
- every watcher is told through `onResync` (an option of the store's `watch`) that it may have missed changes and must read again what it derived from its streams. Without that option the store reports the fact to `onError`. The kernel's `watch` has no such signal, and this package may not change the kernel; code that knows only the kernel's port cannot pass the option. Adding it there is recommended.

`pg_walfile_name` and `pg_current_wal_insert_lsn` fail on a replica, and some managed services do not allow them. `server_timeline()` then returns `NULL`. Changes are still found exactly, but a failover would only be noticed when the numbers go backwards. So, as long as the timeline is unknown, the store acts once a minute as if there had been one: a cheap comparison for subscribers, an `onResync` for watchers.

A failover that loses committed events is beyond this: if a stream ends earlier on the new server than what a subscriber got, that subscriber hears nothing until the stream has grown past that number again. Use synchronous replication, or start subscriptions anew after such a loss.

SQLite has one writer at a time, so a counter raised in the same transaction (`change_position`) is in commit order and a plain "greater than" is exact. A counter that has gone backwards means that the file was replaced by a backup, and leads to the same resync. The memory adapter keeps a list of what grew since the last look. Both report in pages, too.

## What a migration may do unexplained

The check of migration files is a list of what is allowed. Whoever can create a function can do anything later through it: call it, or attach it to a default, an index or a trigger. So creating or changing any function, trigger, rule, operator, cast, extension or policy, any `GRANT`, `REVOKE` or change of default privileges, and any call of a function that is not on a short list of built-ins needs an `-- accept:` line in every phase. `0001_initial.sql` has one for each. Many names are syntax in one place and a possible function in another (`set`, `varying`, `timestamptz(3)`), so the check goes by the place: a type with a size is one only after a column's name, `TYPE`, `::` or `CAST(... AS`. A contract migration is only freer in what may disturb a running release.

The check reads the file with its own tokenizer, so a difference between it and the database's would be a way around it. It follows PostgreSQL on line ends (`\n` and `\r`), on letters beyond ASCII and on dollar quotes. Where people, editors and databases might disagree it refuses: control characters, invisible characters and unusual blanks outside string literals, and a string literal that directly follows another, which PostgreSQL joins into one. The migrator sets `standard_conforming_strings`, on which the reading of backslashes depends. This guards against mistakes and against what a reviewer cannot see; it does not replace the review.

## Migrations outside a transaction

`CREATE INDEX CONCURRENTLY` waits for every running statement. The migrator therefore asks for its lock repeatedly instead of waiting for it inside a statement: a second node waiting that way would never let the first one finish. The lock belongs to the migrator's own connection, and ends with it.

When an index of the wanted name exists, the name proves nothing. The migrator builds the same index on an empty copy of the table, in a transaction that it rolls back, and compares the two definitions as PostgreSQL words them. If they differ it stops and names both.

## Clock

Leases are compared with the database's clock, read at the start of each transaction, so that nodes with different clocks agree on when a lease has ended. Tests pass a clock of their own.

## Vectors

Vectors are stored as a plain `real[]` of unit length, and cast to pgvector's type inside the query when the extension is present. The schema is then the same with and without the extension, and installing it later needs no migration. Search is exact in both cases, and the same to the last digit: pgvector's 32-bit score only preselects, with a margin of its largest possible rounding error, and the 64-bit sum that the other adapters use decides. So no tolerance has to be specified. There is no approximate index: it cannot contain the tenant, so it would search all tenants' vectors and drop the others afterwards, which loses results for small tenants. If a tenant's collection grows beyond what an exact scan can serve, WP12 can add partitions with an index each.

## Limits

- A stranger who can connect can wake the nodes, and can see that something is being appended. Do not let strangers connect.
- `NOTIFY` briefly serialises committing transactions that use it. At very high append rates this is the first thing to measure.
