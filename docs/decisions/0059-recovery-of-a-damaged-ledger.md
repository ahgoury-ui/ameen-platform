# 0059 — A damaged ledger goes on by a signed recovery, and the damage stays in it

Date: 2026-12-25. Work package: WP10. Completes decision 0014, which left this step open.

## The record

`ledger.damage(scope)` says what is wrong and gives it a digest, `state`. `ledger.recover(scope, { state, reason, approvedBy })` appends a record of the new kind `recovery` and a checkpoint, in one append. The recovery is signed like a purge statement, under its own label, and states: the record and hash the ledger is continued from, every finding it accepts, the codes of what else was wrong, the last record the ledger is known to have had when it ended before that, the digest of the damage, the reason, and at least two different people. **Nothing stored is changed or removed.**

Verification then reports the accepted findings under `accepted`, with a notice for each recovery, and `ok` counts only the others. So a verifier accepts the ledger with the damage on record, here and offline, and nobody can read a report of it without seeing the recovery. A verifier from before this decision refuses such an export as `malformed`, which errs on the safe side.

## An accepted finding is that finding and no other

Each accepted finding carries the digest of the record as it was found, and for a gap or a broken link also of the record before it. A second change to the same record, or a rewritten neighbour, is a finding again. Without that, one recovery would be a licence to rewrite the record it accepts.

At most 200 findings are listed one by one. Where there are more, the verifier also states them as runs: all findings of one kind and one cause since the last recovery, with the first and the last record, their number, how many are not in the list, and the first in full. Findings of another kind may lie between those of a run. A recovery then accepts the runs, each with a digest chained over every record of the run as it was found, in their order, and one by one what is in no run. Reason (0118): a key taken out with the time of a theft leaves every signature the platform itself made since as a finding, easily more than 200, and such a ledger could not be recovered at all. A run is that damage and no other: one of its records changed, one more finding of the kind, or one less, is another run, which nobody accepted. A run ends at a recovery, so what is found later never changes what was accepted, and findings a recovery accepted take no room among the 200 that are listed. A purge that removes the front of an accepted run, or a record before one without which a verifier finds fewer of it, says in its signed statement which runs a verifier that begins behind the purge finds, up to the last record that was verified before the purge took the ledger for itself: the ledger verified as a whole up to there, so all of it is damage that was accepted, also what was accepted one by one and is no longer listed behind the purge. Nothing that was added since is stated. At such a purge, as at a recovery, accepted findings give up their place among the 200. A reader goes by `ok` and not by an empty list: what is found while the list is full of findings that are accepted further on is in a run and in no finding (round 4 of the review of work package 16: the offline check and the restore had gone by the list, and passed such damage). Findings about the two ends of a ledger are listed whatever the list holds, so a lost end together with more than 200 findings can be recovered. A known limit, older than runs: two findings of one kind on one record are tied to no digest, and no recovery accepts them. *Listing every finding in the recovery record* was not taken: the record would grow with the damage without a bound.

Refused as before, with `beyondRecovery`: a ledger with more than 200 runs, with more findings that belong to no record than are listed, or with a stored row that cannot be read as the record of its place. Then a restore from a backup is what is left.

## Who may decide

Trust checks that two people are named and that the digest is the one decided on; it does not know who they are. The control plane asks two operators for the approval, **on the platform's ledger**, because the tenant's ledger takes no records (decision 0060). Where the end itself is lost or is not as it was seen, no finding names what stands there now, so the digest covers the number and the hash of the last record too. Records added meanwhile to a ledger that is damaged further back do not change the digest; any other change does, and the decision has to be taken again.

## The remembered checkpoint, and other nodes

A recovery is the only thing that may put the witness back. It writes the witness with the sequence of the recovery record. A node that still remembers an end from before finds that sequence, checks the recovery record's signature, and only then forgets what it saw. Someone who writes such a witness without the signing key changes nothing for a running node. Cut off between the append and the witness, the ledger goes on refusing; the same recovery asked for again finishes it and writes no second record.

When the end of a ledger was cut, the recovery reuses the sequence numbers of the lost records. The statement says up to which record they existed.

## Limits

- **The platform's own ledger** has no recovery through the control plane: the approval would have to be recorded on it. Restore it from a backup.
- After an attacker with the database rewrote a ledger consistently from a point with no checkpoint, there is nothing to find, and so nothing to recover (decision 0014).
