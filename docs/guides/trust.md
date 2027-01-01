# Trust

`@ameen/trust` keeps the evidence: a hash-chained audit ledger per tenant with signed checkpoints and receipts, consent, retention with a purge job, and data-subject requests. It depends on `@ameen/kernel` only and stores everything through the kernel's `StoragePort`. Reasons for the choices: [0010](../decisions/0010-ledger-chain.md), [0011](../decisions/0011-checkpoints-export-verifier.md), [0012](../decisions/0012-purge-erasure-and-job-retention.md), [0013](../decisions/0013-consent-and-the-request-clock.md), [0014](../decisions/0014-damage-stays-visible.md).

The platform is designed to support compliance with privacy and audit rules; using it does not by itself make a deployment compliant.

## Wiring (in `server` only)

```ts
const signer = createLocalSigner(signingKeys, { earlier: retiredPublicKeys });
const trust = createTrust({ storage: store.storage, signer, sources, targets });
// trust.ledger   implements AuditLedgerPort
// trust.consent  implements ConsentPort
// trust.requests, trust.retention
```

| Option | Default | Meaning |
|---|---|---|
| `signer` | – | Signs checkpoints, purges, exports and receipts. `createLocalSigner` takes one key per algorithm: Ed25519 always, and ML-DSA-65 with it where `availableSigningAlgorithms()` lists it. A signer without an Ed25519 key is refused |
| `hashAlgorithm` | `sha-256` | Algorithm of new records. Old records keep theirs |
| `checkpointEvery` | `100` | Records between two automatic checkpoints, at most 1000; `0` for none |
| `maxUnsigned` | twice `checkpointEvery` | The most records that may follow the last checkpoint, at most 1000. Past it, appends reject with `unavailable` until the signer signs again. Nodes may be set differently: a longer unsigned end written by another node is a notice of `verify`, not a finding |
| `onCheckpointFailure` | none | Called each time a due checkpoint could not be written |
| `onIntegrityFailure` | none | Called when an operation was refused because the stored ledger is not what was written. **Set it in the server**: record the event on the platform's ledger and alert. Trust writes nothing to a ledger in that state. It is called after the refusal, nothing waits for it, and it may append to a ledger itself; if that append is refused too, it gets the rejection and is not called again for it. It runs in the context the ledger was made in, so make the ledger outside any tenant's flow; `ledger.unreportedRefusals()` counts the reports it failed to take, and the server should alert on it |
| `pause` | random, below 2^attempt ms, at most 64 | Waits before an append that another writer got in before is tried again |
| `platformLog` | none | Event log for records without a tenant. Without it `appendPlatform` rejects with `unavailable` |
| `responseDays` | `30` | Days a data-subject request may take |
| `sources`, `targets`, `turnsOf` | – | Where other packages hold personal data (`DataSubjectSource`), what they keep for a limited time (`RetentionTarget`), and the turns known to be a person's. Packages that are made after trust are added with `trust.register({ … })` before anything is served |
| `clock`, `ids`, `crypto` | kernel defaults | Injected in tests |

Keys are held in process for now; publish `await signer.publicKeys()` where auditors can fetch it.

## Ledger

```ts
await trust.ledger.append(scope, { type: 'policy.rules.changed', actor, subject: 'rules:orders', data: { version: '12' }, occurredAt });
const receipt = await trust.ledger.writeReceipt(scope, body);        // signs, stores, returns
await trust.ledger.getReceipt(scope, receipt.id);
const { records, bounds } = await trust.ledger.read(scope, { afterSequence: 0, limit: 100 });
await trust.ledger.checkpoint(scope);
const result = await trust.ledger.verify(scope);                      // { ok, findings, … }
for await (const line of trust.ledger.export(scope)) file.write(line + '\n');
await trust.ledger.purge(scope, { before: '2026-01-01T00:00:00Z' });
```

- Every call takes a scope. `read`, `checkpoint`, `verify`, `export` and `purge` also take the platform scope, for the platform's ledger.
- An entry's `type` is a dotted lowercase name; `data` holds identifiers and digests, never content or personal details.
- A write that rejects wrote nothing, unless the store itself could not say whether the append took effect: refuse the operation you were recording. An entry repeated after such a failure may be on the ledger twice; a receipt never is.
- An operation that would write to, export or purge a ledger that was cut short or rewritten rejects with `integrity_failed` and changes nothing. Run `verify` to see what is wrong; do not delete the remembered checkpoint to get past it.
- `writeReceipt` takes the kernel's `ReceiptBody`. The body must name the scope's tenant, carry no signature, and have exactly the fields its stage and outcome have: an unknown field, such as the arguments themselves, is refused with `validation_failed`. If the signer fails, no receipt exists.
- A text in a receipt may be any string. One longer than 1024 characters is stored and returned as `ameen.text-digest-v1:sha-256:<digest>:<length>`: use the receipt that `writeReceipt` returns, not the body you passed. The id is 1 to 256 characters, is never replaced, and must not start with `ameen.text-digest-v1:`.
- A receipt id is written once. Repeating a write with the same id and content returns the stored receipt, so a write that failed can simply be repeated; the same id with other content rejects with `conflict`, unless the id was only claimed, at least fifteen minutes ago, by a write that stored nothing.
- `getReceipt` checks the stored receipt against its hash, its id and its signature before returning it; one that fails rejects with `integrity_failed`.
- Two appends at once never fork the chain; under heavy contention an append may reject with `unavailable`, which is retryable.
- `verify` checks from the first retained record to the end, and against the checkpoint remembered beside the stream, and returns a report; it does not throw on findings. Run it after a restore. If a purge keeps removing records while it reads, it rejects with `conflict`; run it again.
- `purge` verifies the whole ledger first and refuses one with any finding; appends go on while it verifies. Then it holds the ledger, reads it once more, and signs and removes nothing unless that read is what it verified: a record that was changed, removed or given another time in between rejects the purge with `integrity_failed`. On a ledger with accepted damage this second read is a full check, and appends of the process wait for it. `export` and `purge` reject with `conflict` when the ledger keeps changing under them; run them again.
- Trust's own entries: `consent.version.activated`, `consent.granted`, `consent.withdrawn`, `consent.refused`, `retention.schedule.changed`, `retention.started`, `retention.purged`, `dsr.opened`, `dsr.fulfilment_started`, `dsr.completed`, `dsr.rejected`, `dsr.overdue`, `dsr.fulfilment_failed`.

Storage names, for an exit export or an erasure of a whole tenant: stream `trust.ledger`; key-value namespaces `trust.state`, `trust.receipts`, `trust.consent.active`; document collections `trust.consent.versions`, `trust.consent.records`, `trust.requests`; job queue `trust.purge`.

## Verifying an export offline

```
npm run verify:ledger -- demo-shop.jsonl --keys keys.json --ledger tenant/demo-shop
```

The tool needs the export and a file of public keys (`[{ alg, kid, spki }]` or `{ "keys": [...] }`) and nothing else: no database, no network, no platform configuration. Get the keys from the operator by a route other than the export.

`npm run verify:usage` takes the same file and also counts what the tenant used again ([Usage and plans](usage-and-plans.md)).

| Option | Meaning |
|---|---|
| `--keys <file>` | The public keys to trust |
| `--trust-embedded-keys` | Use the keys inside the export instead. Shows that the export is consistent with itself, not who made it |
| `--ledger <name>` | The ledger it must be of: `tenant/<id>` or `platform` |
| `--min-sequence <n>` | It must reach at least this record. An older export is genuine too; this is how to refuse one |
| `--require <algs>` | Algorithms every signature must carry, such as `ed25519,ml-dsa-65`. Default `ed25519` |
| `--json` | Print the whole result |

Exit code 0: verified. 1: not verified, with one line per finding. 2: the check could not be made.

| Finding | Meaning |
|---|---|
| `hash_mismatch` | A record's content was changed |
| `broken_link` | A record does not continue from the one before: removed, inserted or reordered |
| `records_missing`, `out_of_order` | Sequences skip or go back |
| `truncated`, `head_mismatch`, `head_unsigned` | The ledger does not reach its stated end, or does not end with a valid checkpoint |
| `witness_mismatch` | Stored ledger only: the record where the last remembered checkpoint stood is not that checkpoint, or what is remembered is unreadable |
| `unsigned_tail` | Stored ledger only: more than 1000 records follow the last valid checkpoint, more than any writer leaves. More than this node's `maxUnsigned` is a notice |
| `unauthorised_gap` | Records are missing from the front and no signed purge accounts for them |
| `checkpoint_invalid`, `purge_invalid`, `receipt_invalid`, `manifest_invalid` | A signature or statement does not hold under the trusted keys |
| `wrong_ledger` | A record, or the export, belongs to another ledger |
| `algorithm_refused`, `malformed` | An algorithm that is not accepted, or something that is not a record: also a line that repeats a key or is not spelled as the exporter spells it |

At most 200 findings are listed one by one. Where there are more, `runs` gives them together: all findings of one kind and one cause, with the first and the last record, how many there are, how many are not in the list, and the first in full. A recovery accepts such runs ([decision 0059](../decisions/0059-recovery-of-a-damaged-ledger.md)).

**Go by `ok`, never by an empty `findings`.** Something may be wrong that is in a run and in no finding: where the list was full of findings that a recovery or a purge further on accepts, what was found between them is stated in `runs` alone. `wrongIn(result)` gives every line of it, the findings and then the runs that hold more; the offline tool prints the same lines, a restore names them as damage, and a refused purge quotes the first. What is found on the two ends of a ledger, such as a lost end, is always listed.

A line of an export ends with a line feed; keep the file as it was written. A note is printed when the keys you gave include an algorithm, such as ML-DSA-65, that some signatures do not carry; with `--require` that is a finding.

In code: `verifyLedgerExport(text, { trustedKeys })`, or `ExportVerifier` line by line.

## Consent

```ts
await trust.consent.draftVersion(scope, { purpose: 'support-history', version: 'v2', texts: { en: '…', ar: '…' }, actor });
await trust.consent.activateVersion(scope, { purpose: 'support-history', version: 'v2', actor });
await trust.consent.grant(scope, { subjectId, purpose: 'support-history', version: 'v2', locale: 'ar', channel: 'web' });
await trust.consent.check(scope, { subjectId, purpose });     // granted, or never_given | withdrawn | outdated_version
await trust.consent.require(scope, { subjectId, purpose }, actor);   // rejects with consent_missing, and records the refusal
await trust.consent.withdraw(scope, { subjectId, purpose });
```

Purposes and versions are short lowercase names. Putting a new version in force makes earlier consent `outdated_version`. If an activation fails half way, repeat it. A version that was in force once cannot be put in force again. The entries consent writes name a customer by a digest only, as the person concerned and as the actor.

## Retention

```ts
await trust.retention.setSchedule(scope, { ledger: 2555, consent: 365, requests: 730, jobs: 30 }, actor);   // days
await trust.retention.schedulePurge(scope);                     // once per tenant, at start; one job per interval
// the worker, for a job leased from PURGE_QUEUE:
await trust.retention.handlePurgeJob(scope, job);
```

Without a schedule nothing is ever removed. A run writes `retention.started` before it removes anything and rejects, with nothing removed, when it cannot. A purged ledger still verifies, in the store and as an export; its first record is no longer number 1, and it holds the signed statement of what was removed. The server adds four rules: `transcripts` for the records of turns, `workflows` for runs of workflows that have ended, `usage` for the calls to models and `decision-facts` for what is remembered of decisions, which goes after 90 days in any case. Whoever sets a schedule answers for the retention periods the tenant's law requires.

## Data-subject requests

```ts
const request = await trust.requests.open(scope, { subjectId, type: 'access', channel: 'web', actor });
trust.requests.clock(request);                                   // running | overdue | closed
const { data } = await trust.requests.fulfil(scope, request.id, { actor });
await trust.requests.sweepOverdue(scope);                        // daily
```

Types: `access`, `portability`, `erasure`, `rectification`. The clock gives 30 days from receipt; the answer is in time up to and including `dueAt`. Collected data is returned to the caller and not stored. On the server it is everything the platform has about the customer: conversations, actions, what is remembered of decisions, sessions, limits, usage, consent, the requests and the ledger's entries. [Decision 0113](../decisions/0113-where-personal-data-is.md) lists every place, what an erasure leaves there and why. An erasure does not remove ledger records: they are evidence and leave with the retention schedule; the outcome says so, and says the same of the request itself, which the register keeps until its retention rule removes it. If a source fails, the request stays open with what was erased so far, and repeating `fulfil` completes it with the true totals. One `fulfil` runs per request: a second one, and a `reject`, get `conflict` while it runs. 

**Work that is under way cannot undo an erasure.** Whoever keeps something about a person asks for `trust.erasures.stamp(scope, subjectId)` when the work begins, and calls `trust.erasures.holds(scope, subjectId, stamp)` after it was written; on `conflict` it takes back what it wrote. While a person is being erased they are not served, for 15 minutes at most if the server stops in between.

`sweepOverdue` may run on several nodes at once; each overdue request is recorded once.

## Known limits

- **After real damage to a tenant's ledger, every recorded operation for that tenant is refused until the database is restored from a backup that verifies, or the ledger is recovered.** The other way out is a recovery that two operators decide: `ledger.damage(scope)` names the damage, `ledger.recover(scope, …)` lets the ledger go on with a signed record of it, and every later verification and export shows the damage under `accepted` (decision 0059). When a tenant was erased and one with its id is made again, its ledger begins with a signed record of that (`ledger.begin`, decision 0060). After a restore, restart every node: one that kept running remembers the later end and refuses.
- Writers of several nodes take turns at one tenant's ledger (decision 0051). An append can still reject with `unavailable` under a very high rate for one tenant; it may be tried again.
- With the remembered checkpoint intact, up to 1000 forged records after the last checkpoint are at most a notice of `verify`, and a restarted node signs over them with its next checkpoint (decision 0014).
- A consent version's document can show `retired` although it is in force, when two activations overlapped; checks follow the pointer and are right (decision 0013).
- Records written after the last checkpoint of a stored ledger are not signed for until the next one; there are at most `maxUnsigned` of them.
- Someone who can write to the database and also deletes the remembered checkpoint can cut a stored ledger back to an earlier checkpoint, or rewrite its unsigned end, without a finding. Only an anchor outside the database closes that (decision 0014). Keep exports; a later export must contain an earlier one.
- A key may carry a time of validity, and every signature is held against it by the time it was made at, which it names and which is signed with it, in the platform and offline; what was signed before names none and is held against the time of its statement ([signing](signing.md)). A key without one is accepted for any time, as before, and there is no list of revoked keys: a key that was stolen while it was valid signs for that time.
- A purge reads and verifies the whole ledger first, without holding up appends.
- A receipt id that was claimed by a write that stored nothing stays in the index until the id is written again; a lookup of it reads the records since the claim.
- By default the signing keys are held in the process. A key service signs behind `SigningServicePort` ([signing](signing.md)); an adapter for a particular service is not part of the platform.
- Not tested here against PostgreSQL: trust is tested with a fake of the storage port, and with the memory and SQLite stores in `packages/server/tests`.
