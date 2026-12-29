# 0012 — Purge, erasure and what happens to finished jobs

Date: 2026-12-24. Work package: WP03.

## A purge removes a prefix and says so, signed

A ledger loses records only from the front, and only through `ledger.purge(scope, { before })`:

1. Verify the whole stored ledger, exactly as `ledger.verify` does: every retained record and link, the genesis digest or the signed purge that accounts for the start, every signature, and the remembered checkpoint. **A ledger with any finding is not purged** (`integrity_failed`, reported through `onIntegrityFailure`): a purge must not carry damage out of sight and sign for what is left. This costs a read of the whole ledger per purge, once a day by default; the first version checked only the records it was about to remove, which let a purge hide a deleted front or a rewritten ledger. **The verification runs before the purge takes the ledger for itself**, so appends of the same process do not wait for it (they did: an append queued behind a purge of 5,000 receipts waited for seconds). With the ledger held, the purge checks only what can have changed since: the end against the remembered checkpoint and this process's own memory, that the start did not move, that the record at the verified end is still that record, and that every record stored since is hashed and links on from it. A start that moved (another process purged) sends it back to verify again, three times at most, then `conflict`. The signatures of records added in that time are not checked by the purge; they are not removed by it either: the cut never reaches past the verified end.
2. Find the longest run of records from the first retained one that were all written before `before`.
3. Append a `purge` record and a checkpoint, together, and remember that checkpoint as the witness. The purge record holds a signed statement: `{ ledger, through, anchor, reason, purgedAt }`, where `through` is the last sequence to be removed and `anchor` its hash; the message is `"ameen.ledger-purge-v1\n" + canonicalJson(statement)`.
4. Only then call `events.trim`. Receipt index entries of removed receipts are deleted afterwards; one that is left behind by a crash points at a record that is gone, answers "none", and is replaced when the id is used again.

What remains: every record after `through`, which includes the purge statement and its checkpoint. Sequences do not change. If the signer fails, nothing is removed. If the process stops between steps 3 and 4, or storing the statement or the witness fails, nothing was removed; the next purge starts again from the same front, and an unused statement is harmless.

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
- Trust's own entries never carry a customer's identifier. The person a consent entry is about is named by `H("ameen.subject-v1\n" + tenantId + "\n" + subjectId)`; an actor of kind `customer`, and a customer an actor acts for (`onBehalfOf`), is recorded as `subject:<alg>:<that digest>` in the entries of consent and of data-subject requests; requests are named by request id. Staff, agents and services are named as given. This is a pseudonym, not anonymity: whoever knows an id can compute the digest.
- That holds for the entries trust writes. A receipt is signed over the body the caller gave, so its `actor` and `confirmedBy` are what the kernel contract says and the caller wrote; entries appended by other packages carry the actor they pass. An access request finds a person's records by identifier and by pseudonym.
- An erasure's outcome states, per source, what was erased, and for a source that keeps its data how many items it holds and why. For the ledger: kept as evidence until the retention schedule removes it. For the requests register itself: the request, with the person's identifier and its notes, is kept as the record that it was answered, until the retention rule for `requests` removes it.
- A receipt's `actor` is what the caller wrote. Callers should use the tenant's customer identifier, never a name, an address or a number that identifies a person outside the tenant.

Left for WP16: sealing record bodies with a key per tenant, so that destroying the key makes a whole ledger unreadable. Done in [0117](0117-sealed-at-rest.md).

## Retention

A schedule per tenant maps target names to days. Without a schedule, and for a target without a rule, nothing is removed: keeping is the safe default. Targets: `consent` (records of withdrawn consent), `requests` (closed requests), `jobs` (finished jobs), `ledger`, and what other packages register. A run first appends `retention.started` and only then applies each rule, the ledger last, and then appends `retention.purged` with the counts and the failures; a target that fails does not stop the others. If the first entry cannot be written, because the ledger is damaged or the store is away, the run rejects and nothing was removed. An erasure does the same with `dsr.fulfilment_started` before it asks any source to erase. Before this, a run on a damaged ledger deleted closed requests and an erasure emptied its sources, and neither left a record.

The purge runs as a job on the queue `trust.purge`: `schedulePurge` enqueues one per tenant and interval (a day by default, a minute at least; the job's key is the interval its time falls in, so a shorter interval still gets its next job), and `handlePurgeJob` runs the schedule, enqueues the next job and then completes its own, so a crash in between loses nothing. A run with failures is retried after an hour. Leasing jobs across tenants and starting the first job for a tenant belong to the server (WP09).

## Finished jobs: a kernel and store change

Decision 0009 left "removing finished jobs" to this package. It belongs to the storage port, because only the store can delete its rows, and to retention, because job payloads are data with a lifetime. So:

- **Kernel:** `JobQueue.purge(scope, { createdBefore, queue? })` removes jobs that are `done` or `failed` and were created before the given time, in one queue or all, and returns how many. A queued or leased job is never removed.
- **Store:** implemented in the memory backend and in the shared SQL of SQLite and PostgreSQL. A lease that ran out on the last attempt counts as failed, as it does for `get`. No migration: the application role already may delete from `jobs`, and the age is taken from `created_at`. Conformance: one case for the behaviour, one tenant boundary case (the tenant filter of the new statement is one of the mutants), and the forged-scope list.

The age is the time of creation, not of finishing, because the table records no finish time; for retention the difference is the job's running time, and a schema change was not worth it.

## Order of record and effect

Changes that trust makes to its own state (consent, schedule, requests) are written to the ledger first and applied second. If the second step fails, the ledger holds a record of something that did not take effect, and the operation, repeated, records it again. The opposite order could leave a change with no record, which is the worse error for evidence. Reports of what was done (a purge's counts, a request's outcome) are necessarily written after; that is why a retention run and an erasure, which delete, write an entry before they start as well.
