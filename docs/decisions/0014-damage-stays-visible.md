# 0014 — Damage stays visible: the witness, the limit of unsigned records, and what they do not cover

Date: 2026-12-24. Work package: WP03, after the first review.

The first version detected damage when asked (`ledger.verify`) and then let ordinary work erase the evidence: a ledger cut short got a new checkpoint with the next append or export, a rewritten ledger was signed by the next export, and a purge removed a damaged front and signed for the rest. The rule now: **an operation that would sign for a ledger first makes sure that the ledger is the one that was written, and refuses otherwise.**

## What a writer checks before it continues a chain

Each time a process reads the end of a ledger from the store (at first use, after any failed append, before every export):

1. The end must not lie before the witness, nor before the furthest end this process has itself seen.
2. The record at the witness's sequence must be a checkpoint with the witness's hash, computed from the record, not read from it.
3. The record at the furthest end this process has seen must still have the hash it had. If a purge by another process removed it, there is nothing to compare, and that is not damage.
4. The end must match its own hash (decision 0010).

Failing any of these is `integrity_failed`. Append, checkpoint, receipt, export and purge all go through this, so none of them writes onto, or signs for, a ledger that was cut or rewritten. The memory of the process (3) also covers a ledger with no witness: the platform's, and a tenant's before its first checkpoint.

A purge, which is the one operation that removes records, checks more: the whole ledger must verify (decision 0012).

`ledger.verify` reports instead of refusing. It compares the record at the witness's sequence (`witness_mismatch`), treats an end before the witness as `truncated`, and reports `unsigned_tail` when more records follow the last valid checkpoint than the writer ever leaves there.

## The witness never goes back

It is written with compare-and-set, and only to replace an earlier checkpoint. Two processes that write checkpoints 6 and 8 and remember them in the other order leave 8. A purge writes its witness before it trims, so the witness is never before the first retained record; a witness that is, is damage. Something else stored in its place is damage too, not "no witness".

Readers take the witness first and the bounds second, because a writer stores the record before the witness; when a purge by another process moves the start past the witness in between, both are read again. `ledger.verify` also reads the bounds once more at the end and starts over if a purge removed records while it read. A writer that finds what looks like damage looks once more if the start of the stream moved while it read, and a receipt lookup that finds no record where one was looks at the start afterwards. So neither a writer nor a check raises a false alarm because another process was at work; tests run the other process before each storage call in turn.

## Where a refusal is recorded

Not on the damaged ledger. When its end was cut, any append would reuse the sequences of the missing records and destroy the evidence; when it was rewritten, an entry on top would be a record on a forgery. So trust writes nothing to a ledger it has refused, and hands the refusal to `onIntegrityFailure(ledger, error)`. The composition root (WP09) must set it: it records the event on the platform's ledger, through `appendPlatform` under the platform scope, and raises the alert. Trust cannot do that itself, because a refusal usually happens inside a tenant's flow, where the kernel does not hand out the platform scope. The caller of the refused operation gets `integrity_failed` in any case, and `ledger.verify` goes on reporting the damage. Until the server wires the reporter, the refusal reaches only the caller; that is a gap to close in WP09, and the platform event log it needs is the one decision 0010 already asks of the store.

A retention run on a damaged ledger reports `failed: { ledger: 'integrity_failed' }` where it can still append its report, and rejects where it cannot.

## A signer that stops

Covered in decision 0011: at most `maxUnsigned` records follow the last checkpoint; beyond that, appends are refused with `unavailable`. `checkpointEvery` and `maxUnsigned` are at most 1000, because a writer that reads the end from the store looks back that far for the last checkpoint: with a larger interval, writers that keep finding another got in first would each count from their own reload and might never see a checkpoint as due.

## What this does not cover

**Someone who can write to the database and also edits or deletes the witness.** The witness is an unsigned row in the same database as the ledger. With it deleted, such a person can:

- cut the ledger back to any earlier genuine checkpoint: everything up to there verifies, and nothing says that more existed;
- replace the records after the last genuine checkpoint they keep, up to `maxUnsigned` of them, or the whole ledger if it then has no more than `maxUnsigned` records and no checkpoint; a process that is still running and saw the real end refuses, a restarted one does not;
- not more than that: stripping the checkpoints from a longer ledger is `unsigned_tail`, and no checkpoint, purge statement or receipt can be made without the signing key.

Decision 0010 said that `checkpointEvery` "bounds that window". That is true against someone who can only rewrite records; it is not true against someone who also removes the witness, for whom the window is everything since the checkpoint they choose to keep.

**Signing the witness was considered and left out.** A signed witness would be a copy of a checkpoint statement that is already in the ledger. It would stop someone from pointing the witness at a record of their own making, which the comparison with the record's hash stops already. It would not stop deletion, and it would not stop replacing the witness by an older genuine one, since every old checkpoint in the ledger is exactly that. The limit of unsigned records buys more for the same effort, so that was done instead.

**What closes it** is an anchor outside the database that the database's writer cannot change: the latest checkpoint's sequence and hash published where someone else keeps it. Candidates in later packages: the platform's own ledger in another store or account (needs the platform event log, WP09), a key service that counts what it signs (WP16), or simply exports kept by the tenant, which is what `--min-sequence` on the offline verifier is for. Until then, an auditor who holds an earlier export can always tell: a later export must contain it.

**No key revocation or validity period** (decision 0011): a stolen earlier key signs new records.
