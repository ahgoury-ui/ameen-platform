# 0012 — Purge, erasure and what happens to finished jobs

Date: 2026-12-24. Work package: WP03.

## A purge removes a prefix and says so, signed

A ledger loses records only from the front, and only through `ledger.purge(scope, { before })`:

1. Find the longest run of records from the first retained one that were all written before `before`. Every record passed is checked against its hash and its predecessor. **A ledger that does not verify is not purged** (`integrity_failed`): a purge must not carry damage out of sight.
2. Append a `purge` record and a checkpoint, together. The purge record holds a signed statement: `{ ledger, through, anchor, reason, purgedAt }`, where `through` is the last sequence to be removed and `anchor` its hash; the message is `"ameen.ledger-purge-v1\n" + canonicalJson(statement)`.
3. Only then call `events.trim`. Receipt index entries of removed receipts are deleted afterwards; one that is left behind by a crash is removed when it is next looked up.

What remains: every record after `through`, which includes the purge statement and its checkpoint. Sequences do not change. If the signer fails, nothing is removed. If the process stops between steps 2 and 3, the next purge starts again from the same front; the unused statement is harmless.

## How the verifier tells a purge from a deletion

A ledger that starts at sequence 1 needs nothing. A ledger whose first record has sequence `n > 1` verifies only if it contains a purge statement with a valid signature, `through = n - 1`, and an `anchor` equal to the first record's `previous`. Anything else is `unauthorised_gap`.

- Records removed from the front without a purge: no statement names that position.
- One record more than the purge covered: the statement names another position.
- A statement rewritten to cover more, with everything hashed again: its signature fails (`purge_invalid`).
- The store told that a deletion was a trim (`firstRetained` raised): the verifier does not take the store's word, it wants the statement.

The statement has its own signature, and does not rest on the checkpoint after it, because it is what allows records to be absent: a statement forged into the unsigned tail of a stored ledger must not be signed for by the next checkpoint and then pass.

The statement that accounts for the current start is always retained: it lies after the records it removed, and a later purge that removes it writes its own. Truncation and deletion in what remains are detected exactly as before (decision 0011).

## Erasure does not rewrite the chain

A data-subject erasure deletes what sources can delete (consent records, and whatever other packages register) and leaves the ledger as it is. Ledger records leave by the retention schedule, in a signed purge, for everyone at once.

Why: the event log is append-only, and the alternative (bodies stored outside the chain under a salted digest, so that single bodies can be dropped) needs two writes per record in two stores, which the storage port cannot make atomic. A ledger that can lose single records on request also proves less. And the records are evidence of actions a tenant must be able to show for its retention period.

What makes this tolerable:

- The ledger is designed to hold identifiers and digests, not content: receipts carry digests of arguments and results (kernel contract), audit entries carry ids.
- Trust's own entries about a person name them by `H("ameen.subject-v1\n" + tenantId + "\n" + subjectId)` only (consent given, withdrawn, refused), and data-subject requests are named by request id. This is a pseudonym, not anonymity: whoever knows an id can compute the digest.
- An erasure's outcome states, per source, what was erased and what was kept and why. For the ledger: kept as evidence until the retention schedule removes it.
- A receipt's `actor` is what the caller wrote. Callers should use the tenant's customer identifier, never a name, an address or a number that identifies a person outside the tenant.

Left for WP16: sealing record bodies with a key per tenant, so that destroying the key makes a whole ledger unreadable.

## Retention

A schedule per tenant maps target names to days. Without a schedule, and for a target without a rule, nothing is removed: keeping is the safe default. Targets: `consent` (records of withdrawn consent), `requests` (closed requests), `jobs` (finished jobs), `ledger`, and what other packages register. A run applies each rule, the ledger last, and then appends `retention.purged` with the counts and the failures; a target that fails does not stop the others.

The purge runs as a job on the queue `trust.purge`: `schedulePurge` enqueues one per tenant and day, and `handlePurgeJob` runs the schedule, enqueues the next day's job and then completes its own, so a crash in between loses nothing. A run with failures is retried after an hour. Leasing jobs across tenants and starting the first job for a tenant belong to the server (WP09).

## Finished jobs: a kernel and store change

Decision 0009 left "removing finished jobs" to this package. It belongs to the storage port, because only the store can delete its rows, and to retention, because job payloads are data with a lifetime. So:

- **Kernel:** `JobQueue.purge(scope, { createdBefore, queue? })` removes jobs that are `done` or `failed` and were created before the given time, in one queue or all, and returns how many. A queued or leased job is never removed.
- **Store:** implemented in the memory backend and in the shared SQL of SQLite and PostgreSQL. A lease that ran out on the last attempt counts as failed, as it does for `get`. No migration: the application role already may delete from `jobs`, and the age is taken from `created_at`. Conformance: one case for the behaviour, one tenant boundary case (the tenant filter of the new statement is one of the mutants), and the forged-scope list.

The age is the time of creation, not of finishing, because the table records no finish time; for retention the difference is the job's running time, and a schema change was not worth it.

## Order of record and effect

Changes that trust makes to its own state (consent, schedule, requests) are written to the ledger first and applied second. If the second step fails, the ledger holds a record of something that did not take effect, and the operation, repeated, records it again. The opposite order could leave a change with no record, which is the worse error for evidence. Reports of what was done (a purge's counts, a request's outcome) are necessarily written after.
