# 0008 — PostgreSQL: roles, and work that crosses tenants

Date: 2026-12-24. Work package: WP02.

## Context

The application role is bound by row-level security. Some platform operations look across tenants: leasing due jobs of any tenant, finding which streams have grown, and deleting expired entries. Giving the role `BYPASSRLS`, or a second connection with more rights, would remove the barrier for everything else in the process.

## Decision

Four `SECURITY DEFINER` functions owned by the migration role do exactly these. None returns a payload.

| Function | Returns |
|---|---|
| `lease_jobs` | Tenant, job id, queue, token and expiry of each leased job |
| `changed_streams` | Tenant, name and last sequence of streams with given prefixes that grew lately; for `watch` |
| `stream_heads` | The same for exactly the streams asked for; for subscriptions |
| `sweep_expired` | How many expired entries it deleted |

PostgreSQL lets everyone execute a new function. The migration takes that away for these and, with `ALTER DEFAULT PRIVILEGES`, for every function the owner role creates later in this database; only `ameen_app` is granted them. A test reads the catalogue. These changes were made in `0001_initial.sql` itself, although an applied file must never be edited: it has not been released, and no database exists outside tests.

Row-level security is forced on the owner too, so the functions alone would see nothing. Each has a policy for the owner that admits it only while a setting is on, which the function sets and clears in its body. The setting does nothing for the application role, because the policy is not granted to it. (Attaching the setting to the function definition would be neater, but PostgreSQL allows that only to a superuser.)

All refuse to run unless the transaction is a platform one (`app.platform`), and the registry and directory tables carry the same condition. That guards against mistakes in this package, not against an attacker who can run SQL as the application: such a person can set `app.tenant_id` too.

The group role is called `ameen_app` in every installation, because the grants are part of the migration files and those are covered by checksums.

## Notifications are only a wake-up

PostgreSQL has no permissions on notification channels. Any role that can connect to the server's database can send on `ameen_changes` and listen to it. Therefore:

- **Nothing in a notification is believed, or even read.** It makes the node look into the database, and only rows that were read there advance what has been delivered. A forged notification costs a look; looks are at least 20 ms apart and one at a time, so a flood costs little.
- **Our notifications have an empty payload.** Whoever listens learns when a transaction appended something, and neither the tenant nor the stream.

One look serves all consumers of a node. Subscriptions ask `stream_heads` for their own streams, one key lookup each, so the activity of other tenants costs them nothing. Watches share one `changed_streams` query with their prefixes. The price of the empty payload is that every append anywhere wakes every node that has a consumer.

## Migrations outside a transaction

`CREATE INDEX CONCURRENTLY` waits for every running statement. The migrator therefore asks for its lock repeatedly instead of waiting for it inside a statement: a second node waiting that way would never let the first one finish. The lock belongs to the migrator's own connection, and ends with it.

## Clock

Leases are compared with the database's clock, read at the start of each transaction, so that nodes with different clocks agree on when a lease has ended. Tests pass a clock of their own.

## Vectors

Vectors are stored as a plain `real[]` of unit length, and cast to pgvector's type inside the query when the extension is present. The schema is then the same with and without the extension, and installing it later needs no migration. Search is exact in both cases, and the same to the last digit: pgvector's 32-bit score only preselects, with a margin of its largest possible rounding error, and the 64-bit sum that the other adapters use decides. So no tolerance has to be specified. There is no approximate index: it cannot contain the tenant, so it would search all tenants' vectors and drop the others afterwards, which loses results for small tenants. If a tenant's collection grows beyond what an exact scan can serve, WP12 can add partitions with an index each.

## Limits

- A stranger who can connect can wake the nodes, and can see that something is being appended. Do not let strangers connect.
- `NOTIFY` briefly serialises committing transactions that use it. At very high append rates this is the first thing to measure.
