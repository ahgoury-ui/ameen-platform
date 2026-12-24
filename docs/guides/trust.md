# Trust

`@ameen/trust` keeps the evidence: a hash-chained audit ledger per tenant with signed checkpoints and receipts, consent, retention with a purge job, and data-subject requests. It depends on `@ameen/kernel` only and stores everything through the kernel's `StoragePort`. Reasons for the choices: [0010](../decisions/0010-ledger-chain.md), [0011](../decisions/0011-checkpoints-export-verifier.md), [0012](../decisions/0012-purge-erasure-and-job-retention.md), [0013](../decisions/0013-consent-and-the-request-clock.md).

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
| `signer` | – | Signs checkpoints, purges, exports and receipts. `createLocalSigner` takes one key per algorithm: Ed25519, and ML-DSA-65 where `availableSigningAlgorithms()` lists it |
| `hashAlgorithm` | `sha-256` | Algorithm of new records. Old records keep theirs |
| `checkpointEvery` | `100` | Records between two automatic checkpoints; `0` for none |
| `platformLog` | none | Event log for records without a tenant. Without it `appendPlatform` rejects with `unavailable` |
| `responseDays` | `30` | Days a data-subject request may take |
| `sources` | – | Where other packages hold personal data (`DataSubjectSource`) |
| `targets` | – | What other packages keep for a limited time (`RetentionTarget`) |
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
- A write that fails rejects, and nothing was written: refuse the operation you were recording.
- `writeReceipt` takes the kernel's `ReceiptBody`. The body must name the scope's tenant, have a new id and carry no signature. If the signer fails, no receipt exists.
- Two appends at once never fork the chain; under heavy contention an append may reject with `unavailable`, which is retryable.
- `verify` checks from the first retained record to the end and returns a report; it does not throw on findings. Run it after a restore.
- Trust's own entries: `consent.version.activated`, `consent.granted`, `consent.withdrawn`, `consent.refused`, `retention.schedule.changed`, `retention.purged`, `dsr.opened`, `dsr.completed`, `dsr.rejected`, `dsr.overdue`, `dsr.fulfilment_failed`.

Storage names, for an exit export or an erasure of a whole tenant: stream `trust.ledger`; key-value namespaces `trust.state`, `trust.receipts`, `trust.consent.active`; document collections `trust.consent.versions`, `trust.consent.records`, `trust.requests`; job queue `trust.purge`.

## Verifying an export offline

```
npm run verify:ledger -- demo-shop.jsonl --keys keys.json --ledger tenant/demo-shop
```

The tool needs the export and a file of public keys (`[{ alg, kid, spki }]` or `{ "keys": [...] }`) and nothing else: no database, no network, no platform configuration. Get the keys from the operator by a route other than the export.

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
| `unauthorised_gap` | Records are missing from the front and no signed purge accounts for them |
| `checkpoint_invalid`, `purge_invalid`, `receipt_invalid`, `manifest_invalid` | A signature or statement does not hold under the trusted keys |
| `wrong_ledger` | A record, or the export, belongs to another ledger |
| `algorithm_refused`, `malformed` | An algorithm that is not accepted, or something that is not a record |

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

Purposes and versions are short lowercase names. Putting a new version in force makes earlier consent `outdated_version`. The ledger names the person by a digest only.

## Retention

```ts
await trust.retention.setSchedule(scope, { ledger: 2555, consent: 365, requests: 730, jobs: 30 }, actor);   // days
await trust.retention.schedulePurge(scope);                     // once per tenant, at start
// the worker, for a job leased from PURGE_QUEUE:
await trust.retention.handlePurgeJob(scope, job);
```

Without a schedule nothing is ever removed. A purged ledger still verifies, in the store and as an export; its first record is no longer number 1, and it holds the signed statement of what was removed. Whoever sets a schedule answers for the retention periods the tenant's law requires.

## Data-subject requests

```ts
const request = await trust.requests.open(scope, { subjectId, type: 'access', channel: 'web', actor });
trust.requests.clock(request);                                   // running | overdue | closed
const { data } = await trust.requests.fulfil(scope, request.id, { actor });
await trust.requests.sweepOverdue(scope);                        // daily
```

Types: `access`, `portability`, `erasure`, `rectification`. The clock gives 30 days from receipt; the answer is in time up to and including `dueAt`. Collected data is returned to the caller and not stored. An erasure does not remove ledger records: they are evidence and leave with the retention schedule; the outcome says so.

## Known limits

- There is no event log for the platform's own ledger in the store yet.
- Records written after the last checkpoint of a stored ledger are not signed for until the next one.
- A receipt whose index entry was lost in a crash is on the ledger but is not found by id.
- Signing keys are held in the process; a key service is planned (WP16).
- Not tested here against PostgreSQL: trust is tested with a fake of the storage port, and with the memory and SQLite stores in `packages/server/tests`.
