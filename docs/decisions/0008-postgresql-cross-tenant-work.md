# 0008 — PostgreSQL: roles, and work that crosses tenants

Date: 2026-12-24. Work package: WP02.

## Context

The application role is bound by row-level security. Two platform operations look across tenants: leasing due jobs of any tenant, and finding which streams have grown when notifications were missed. Giving the role `BYPASSRLS`, or a second connection with more rights, would remove the barrier for everything else in the process.

## Decision

Two `SECURITY DEFINER` functions owned by the migration role do exactly these: `lease_jobs` returns tenant, job id, queue, token and expiry; `changed_streams` returns tenant, stream name and last sequence. Neither returns a payload.

Row-level security is forced on the owner too, so the functions alone would see nothing. Each has a policy for the owner that admits it only while a setting is on, which the function sets and clears in its body. The setting does nothing for the application role, because the policy is not granted to it. (Attaching the setting to the function definition would be neater, but PostgreSQL allows that only to a superuser.)

Both refuse to run unless the transaction is a platform one (`app.platform`), and the registry and directory tables carry the same condition. That guards against mistakes in this package, not against an attacker who can run SQL as the application: such a person can set `app.tenant_id` too.

The group role is called `ameen_app` in every installation, because the grants are part of the migration files and those are covered by checksums.

## Clock

Leases are compared with the database's clock, read at the start of each transaction, so that nodes with different clocks agree on when a lease has ended. Tests pass a clock of their own.

## Vectors

Vectors are stored as a plain `real[]` of unit length, and cast to pgvector's type inside the query when the extension is present. The schema is then the same with and without the extension, and installing it later needs no migration. Search is exact in both cases. There is no approximate index: it cannot contain the tenant, so it would search all tenants' vectors and drop the others afterwards, which loses results for small tenants. If a tenant's collection grows beyond what an exact scan can serve, WP12 can add partitions with an index each.

## Limits

- `LISTEN` is not subject to row-level security. A notification carries tenant id, stream name and sequence, and only the platform's own processes connect to the database.
- `NOTIFY` briefly serialises committing transactions that use it. At very high append rates this is the first thing to measure.
