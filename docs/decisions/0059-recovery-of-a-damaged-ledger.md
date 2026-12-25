# 0059 — A damaged ledger goes on by a signed recovery, and the damage stays in it

Date: 2026-12-25. Work package: WP10. Completes decision 0014, which left this step open.

## The record

`ledger.damage(scope)` says what is wrong and gives it a digest, `state`. `ledger.recover(scope, { state, reason, approvedBy })` appends a record of the new kind `recovery` and a checkpoint, in one append. The recovery is signed like a purge statement, under its own label, and states: the record and hash the ledger is continued from, every finding it accepts, the codes of what else was wrong, the last record the ledger is known to have had when it ended before that, the digest of the damage, the reason, and at least two different people. **Nothing stored is changed or removed.**

Verification then reports the accepted findings under `accepted`, with a notice for each recovery, and `ok` counts only the others. So a verifier accepts the ledger with the damage on record, here and offline, and nobody can read a report of it without seeing the recovery. A verifier from before this decision refuses such an export as `malformed`, which errs on the safe side.

## An accepted finding is that finding and no other

Each accepted finding carries the digest of the record as it was found, and for a gap or a broken link also of the record before it. A second change to the same record, or a rewritten neighbour, is a finding again. Without that, one recovery would be a licence to rewrite the record it accepts.

At most 200 findings are listed, and a ledger with more than that is refused, as is one where a stored row cannot be read as the record of its place: then a restore from a backup is what is left, and `beyondRecovery` says so.

## Who may decide

Trust checks that two people are named and that the digest is the one decided on; it does not know who they are. The control plane asks two operators for the approval, **on the platform's ledger**, because the tenant's ledger takes no records (decision 0060). Where the end itself is lost or is not as it was seen, no finding names what stands there now, so the digest covers the number and the hash of the last record too. Records added meanwhile to a ledger that is damaged further back do not change the digest; any other change does, and the decision has to be taken again.

## The remembered checkpoint, and other nodes

A recovery is the only thing that may put the witness back. It writes the witness with the sequence of the recovery record. A node that still remembers an end from before finds that sequence, checks the recovery record's signature, and only then forgets what it saw. Someone who writes such a witness without the signing key changes nothing for a running node. Cut off between the append and the witness, the ledger goes on refusing; the same recovery asked for again finishes it and writes no second record.

When the end of a ledger was cut, the recovery reuses the sequence numbers of the lost records. The statement says up to which record they existed.

## Limits

- **The platform's own ledger** has no recovery through the control plane: the approval would have to be recorded on it. Restore it from a backup.
- After an attacker with the database rewrote a ledger consistently from a point with no checkpoint, there is nothing to find, and so nothing to recover (decision 0014).
