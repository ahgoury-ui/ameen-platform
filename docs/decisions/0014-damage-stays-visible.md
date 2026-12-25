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

`ledger.verify` reports instead of refusing. It compares the record at the witness's sequence (`witness_mismatch`), treats an end before the witness as `truncated`, and reports `unsigned_tail` when more than 1000 records follow the last valid checkpoint, which is more than any limit lets a writer leave there. More than this node's own limit is a notice: nodes may be set differently (decision 0011).

## The witness never goes back

It is written with compare-and-set, and only to replace an earlier checkpoint. Two processes that write checkpoints 6 and 8 and remember them in the other order leave 8. A purge writes its witness before it trims, so the witness is never before the first retained record; a witness that is, is damage. Something else stored in its place is damage too, not "no witness".

Readers take the witness first and the bounds second, because a writer stores the record before the witness; when a purge by another process moves the start past the witness in between, both are read again. `ledger.verify` also reads the bounds once more at the end and starts over if a purge removed records while it read. A writer that finds what looks like damage looks once more if the start of the stream moved while it read, and a receipt lookup that finds no record where one was looks at the start afterwards. So neither a writer nor a check raises a false alarm because another process was at work; tests run the other process before each storage call in turn.

## Where a refusal is recorded

Not on the damaged ledger. When its end was cut, any append would reuse the sequences of the missing records and destroy the evidence; when it was rewritten, an entry on top would be a record on a forgery. So trust writes nothing to a ledger it has refused, and hands the refusal to `onIntegrityFailure(ledger, error)`. The composition root (WP09) must set it: it records the event on the platform's ledger, through `appendPlatform` under the platform scope, and raises the alert.

The reporter is called after the refused operation has let go of the ledger, and nothing waits for it. The first version awaited it while the ledger was held: a reporter that appended to the platform ledger, as this decision tells it to, then waited for the very call that waited for it whenever the platform ledger was the damaged one, and every later platform append in that process waited behind them. Now a reporter may append to any ledger, be slow, throw or never answer; the ledger is not affected. A refusal that the reporter runs into in its own work (its append to a damaged platform ledger) comes back to it as a rejected call and is not reported to it again, so reporting ends; the reporter should then alert by another route. Each refusal is reported, also while an earlier report is still running.

**The reporter runs where the ledger was made, not in the tenant's flow that was refused.** A refusal usually happens inside `withTenant`, and the kernel refuses the platform scope there; a reporter called in that flow could not append to the platform ledger at all, its error was discarded, and nobody was told. `createAuditLedger` therefore ties what it is given and calls later to the context in force when the ledger is made, with the kernel's `bindTenantContext`: `onIntegrityFailure`, `onCheckpointFailure`, and the signer's `sign` and `publicKeys` (a key service may need the platform scope as well). Make the ledger in the composition root, outside any tenant's flow. Not bound, on purpose: data-subject sources and retention targets, which are called with a tenant's scope to work for that tenant and belong in that tenant's flow; `pause`, the clock and the id generator, which use no context; and the platform event log, whose every call takes the platform scope as an argument. Trust keeps no job handlers: the worker calls `handlePurgeJob`.

**A reporter that fails is counted.** `ledger.unreportedRefusals()` is the number of refusals the reporter threw on or rejected since the process started. The server (WP09) should show it in its health report and alert when it is above 0: it means damage was found and the report of it was lost. A hook for the failure was considered and left out, since it would be a second reporter with the same ways to fail; a number that a health check reads cannot fail that way. A reporter that never answers is not counted, because nothing says it will not.

**Work a reporter starts and leaves running counts as the reporter's own.** The mark that says "inside the reporter" follows everything the reporter starts, also a timer or a task it does not wait for. A refusal such work runs into later is returned to it and not reported. A reporter should do its recording and return. Trust cannot do that itself, because a refusal usually happens inside a tenant's flow, where the kernel does not hand out the platform scope. The caller of the refused operation gets `integrity_failed` in any case, and `ledger.verify` goes on reporting the damage. Until the server wires the reporter, the refusal reaches only the caller; that is a gap to close in WP09, and the platform event log it needs is the one decision 0010 already asks of the store.

A retention run and an erasure write an entry before they remove anything (decision 0012), so on a damaged ledger they reject at that entry and delete nothing.

## A signer that stops

Covered in decision 0011: at most `maxUnsigned` records follow the last checkpoint; beyond that, appends are refused with `unavailable`. `checkpointEvery` and `maxUnsigned` are at most 1000, because a writer that reads the end from the store looks back that far for the last checkpoint: with a larger interval, writers that keep finding another got in first would each count from their own reload and might never see a checkpoint as due.

## What this does not cover

**Someone who can write to the database and also edits or deletes the witness.** The witness is an unsigned row in the same database as the ledger. With it deleted, such a person can:

- cut the ledger back to any earlier genuine checkpoint: everything up to there verifies, and nothing says that more existed;
- replace the records after the last genuine checkpoint they keep, up to `maxUnsigned` of them, or the whole ledger if it then has no more than `maxUnsigned` records and no checkpoint; a process that is still running and saw the real end refuses, a restarted one does not;
- with the witness left as it is: add up to 1000 forged records after the last checkpoint, or replace those that are there. They are hashed and linked like any others, nothing signs for the end of a stored ledger, and `ledger.verify` has no finding; it has a notice when there are more of them than this node's `maxUnsigned`. A process that is still running and saw the real end refuses to continue; a restarted one continues, and its next checkpoint signs over them. This is the window decision 0010 describes, and the notice instead of the finding (decision 0011) widened it from `maxUnsigned` to 1000 records;
- strip the checkpoints from a ledger of up to 1000 records and rewrite it: that is a notice when it is more than the node's `maxUnsigned`, and a finding only beyond 1000, because a healthy ledger written by a node with a larger limit looks the same (decision 0011);
- not more than that: no checkpoint, purge statement or receipt can be made without the signing key.

Decision 0010 said that `checkpointEvery` "bounds that window". That is true against someone who can only rewrite records; it is not true against someone who also removes the witness, for whom the window is everything since the checkpoint they choose to keep.

**Signing the witness was considered and left out.** A signed witness would be a copy of a checkpoint statement that is already in the ledger. It would stop someone from pointing the witness at a record of their own making, which the comparison with the record's hash stops already. It would not stop deletion, and it would not stop replacing the witness by an older genuine one, since every old checkpoint in the ledger is exactly that. The limit of unsigned records buys more for the same effort, so that was done instead.

**What closes it** is an anchor outside the database that the database's writer cannot change: the latest checkpoint's sequence and hash published where someone else keeps it. Candidates in later packages: the platform's own ledger in another store or account (needs the platform event log, WP09), a key service that counts what it signs (WP16), or simply exports kept by the tenant, which is what `--min-sequence` on the offline verifier is for. Until then, an auditor who holds an earlier export can always tell: a later export must contain it.

**No key revocation or validity period** (decision 0011): a stolen earlier key signs new records.

## After damage: there is no recovery step yet

> Since WP10 there is one: decision 0059.

This is the fail-closed choice, and it has a price that an operator must know:

- **After real damage, every append for that tenant is refused, for good.** Entries, receipts, checkpoints, exports and purges all reject with `integrity_failed`. Actions that must be recorded can therefore not run for that tenant: one corrupted row of its ledger stops them all. Other tenants are not affected. Nothing in this package lifts the refusal: deleting the witness by hand is exactly what an attacker would do, and must not become the procedure.
- **A restore to an earlier point looks like a cut.** After a database restore the ledger ends before the witness, or before what a running process saw. If the witness was restored with it, a restarted process continues from the restored end; a process that kept running refuses until it is restarted, because its own memory of the end is the only check a ledger without a witness has. Restart every node after a restore, and run `ledger.verify`.

What is missing is a **signed recovery step**: a record, signed like a purge statement, that says from which record and hash the ledger is accepted again, what was found, and who approved it, so that a verifier accepts the ledger with the damage on record instead of without it. It belongs to **WP10 (control plane)**: it is an operator's decision about one tenant, it needs the two-person approval of WP04 and an interface to act through, and the record format and its check in the verifier are a small addition to this package that WP10 brings with it. WP16 (security) changes where the signing key is held, not who decides. Until then the recovery from real damage is a restore of the database from a backup that verifies.
