# 0011 — Checkpoints, the export format and the offline verifier

Date: 2026-12-24. Work package: WP03.

## What a checkpoint signs

A checkpoint is a record of the chain. Its body is a statement and a signature over it:

```
statement = { ledger, sequence, hash, createdAt }      // the record before the checkpoint, and that record's hash
message   = "ameen.ledger-checkpoint-v1\n" + canonicalJson(statement)
```

Because every record contains the hash of its predecessor, one signature over the last hash signs for the whole chain before it. The verifier requires the statement to name exactly the position the checkpoint stands at.

When: after every `checkpointEvery` records (default 100, at most 1000), on request (`ledger.checkpoint`), before every export and with every purge. A checkpoint that is due and cannot be signed does not undo the append it followed; it is reported through `onCheckpointFailure` and tried again with the next append. That goes on only up to `maxUnsigned` records after the last checkpoint (default twice `checkpointEvery`, at most 1000): the record that would exceed it is written in one append together with a checkpoint before it, or not at all, and the append rejects with `unavailable`. A signer that has stopped is therefore not silent for long, whether or not anyone listens to the reports. The limit cannot be switched off while automatic checkpoints are on.

The last checkpoint record's sequence and hash are also kept beside the stream, in the tenant's key-value store: the witness. What it is used for, and what it cannot do, is decision 0014.

## The signer

```ts
interface LedgerSigner {
  sign(message: string): Promise<Signature | CompositeSignature>;
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}
```

It is asynchronous although the kernel signs in process today, so a key service or hardware signer (WP16) fits without a change to callers or to anything stored. Every signature carries its algorithm and key id; the verifier picks the key by both. `createLocalSigner(keys)` signs with one key plainly, and with several (Ed25519 and ML-DSA-65 where the runtime has it) as a kernel composite signature. After a rotation the earlier public keys are passed as `earlier`, so old checkpoints still verify.

By default the verifier requires Ed25519. Every further component the runtime can check must also be valid (the kernel's composite rule); one it cannot check is reported as a notice. `requireAlgorithms` raises the bar, for example to both algorithms. This is what "post-quantum-ready" means here: the second signature is written and checked where the runtime supports it. Its absence is a notice, not a finding, unless `requireAlgorithms` asks for it: when the verifier was given a trusted key of an algorithm and a signature carries no part of that algorithm, the report says so and names the first such record. A verifier that was given no such key has nothing to compare with and reports nothing.

## The export

JSON lines, UTF-8:

```
{ "format": "ameen.ledger-export-v1", "manifest": { ledger, firstSequence, lastSequence, head, exportedAt }, "signature": …, "keys": [ … ] }
{ record }
{ record }
…
```

- The header is signed: `"ameen.ledger-export-v1\n" + canonicalJson(manifest)`.
- The export always ends with a checkpoint (one is written if the chain does not end with one), so no record in it is unsigned.
- It holds one ledger, from its first retained record. One tenant's export contains nothing of another tenant and verifies alone.
- `ledger.export(scope)` returns an async iterable of lines, bound to the tenant context (kernel guide), and reads the stream in pages of 500.
- A line ends with a line feed and nothing else. The exporter writes U+2028 and U+2029 as escapes, because JSON allows them raw inside a text and some line readers split on them; the parsed value, and so every hash, is the same either way.
- A line is a record only if it is exactly what the exporter writes for the value it parses to (with those two characters escaped or not, and with a carriage return before the line feed tolerated). So a line cannot say two things: JSON with a repeated key reads as its last value here and may read as its first elsewhere, and is refused as `malformed`. The header has exactly its four fields and the manifest its five; anything else is not a header.
- The start and the end stated in the header come from one read of the stream's bounds, taken after the closing checkpoint, and are used only if the end is still that checkpoint. If another node keeps writing or purging meanwhile, the export is refused with `conflict` instead of being signed with a start that belongs to another state.

## How the verifier trusts a key

It does not trust the export. `keys` in the header is a convenience for finding the right key; a verifier uses public keys it obtained from the operator by another route (`--keys <file>`). Without them the tool refuses to run. `--trust-embedded-keys` is the explicit alternative, and its result says what it is worth: the export is consistent with itself, which anyone can achieve with a key of their own.

## What is detected, and by what

| Attack | Finding |
|---|---|
| A record changed | `hash_mismatch` at that record |
| Changed and hashed again | `broken_link` at the next record |
| Everything after it hashed again | `checkpoint_invalid` at every later checkpoint, `head_mismatch`, `head_unsigned` |
| Records swapped | `out_of_order`, `broken_link` |
| A record removed from the middle | `records_missing`, `broken_link` |
| Records removed from the front | `unauthorised_gap` (decision 0012) |
| The file cut short | `truncated`, `head_mismatch`; the header states the last record and is signed |
| Cut exactly at an earlier checkpoint, header edited to match | `manifest_invalid` |
| A record of another tenant put in | `wrong_ledger`, `broken_link` |
| A field added outside the hash | `malformed` |
| A line with a repeated key, or spelled otherwise than the exporter spells it | `malformed` |
| Records rewritten and relinked, a genuine checkpoint left in place | `checkpoint_invalid`: a checkpoint must name the position and hash it follows |
| A stored ledger rewritten, the remembered checkpoint untouched | `witness_mismatch` |
| Checkpoints stripped from a stored ledger | `unsigned_tail`, when more than `maxUnsigned` records follow the last valid checkpoint |

The same checks run on a stored ledger (`ledger.verify(scope)`), with the store's own bounds and the remembered checkpoint in place of the manifest.

## Receipts: an id is written once

`writeReceipt` first claims the id in the index (`trust.receipts`), with the digest of the body and the end of the ledger at that moment, and only then appends the signed receipt. The step that appends looks through every record since that end for the same id, and the append names the end it looked up to, so the store refuses it if anything was added in between and the step looks again. Of any number of writers of one id, in one process or several, exactly one record results.

- The same id with the same content returns the receipt that is stored, with its original signature. A caller whose write was rejected, or who never got the answer, repeats it.
- The same id with other content is refused with `conflict`.
- A write that rejects has either stored nothing or stored the one receipt a repeat will return. Nothing is ever stored twice.
- `getReceipt` returns only what it has checked: the record's hash, that the content is the one the id was claimed for, and the signature under the signer's published keys. A receipt that fails is refused with `integrity_failed` and reported; the index entry is evidence and is not deleted.
- A claim whose write never happened leaves an index entry and no receipt: `getReceipt` answers "none", after looking through the records since the claim.

## `tools/verify-ledger.mjs`

A thin command around `ExportVerifier` from `@ameen/trust`: it reads the export and the key file, and nothing else. It splits the export on line feeds itself; `node:readline` also splits on U+2028 and U+2029, and so cut a healthy record in two. It imports `node:fs`, `node:util` and `@ameen/trust`; a test pins that list. All hashing and signature checking goes through the kernel's registry, so the tool uses no `node:crypto` of its own. Exit codes: 0 verified, 1 not verified, 2 the check could not be made.

## Limits

- **An older, genuine export is a valid export.** Nothing in a file can show that a newer one exists. A verifier who knows how far the ledger should reach passes `--min-sequence`; the report states the last sequence and the export time.
- Records after the last checkpoint of a stored ledger are not signed for yet (decision 0010). An export has none.
- The verifier checks every receipt's signature and tenant, not its fields. The writer does: `writeReceipt` refuses a body that lacks a field its stage and outcome have in the kernel contract, or carries one they do not have, at the top level and inside `action`, `policy`, `confirmation`, `mandate`, `execution`, `timings` and `actor`. The type alone was not enough: a caller that went around it could have had raw arguments signed into a ledger that cannot drop a single record. What stays possible is free text in the fields that are text (a reason's message, an executor target); callers answer for those.
- There is no key revocation and no validity period. A verifier accepts a signature under any key in its key file, whenever it was made: an earlier key that was stolen signs new records as well as old ones. Until a key service (WP16) gives keys a period of validity that a checkpoint can be held against, the only way to stop trusting a key is to remove it from the published file, and then the checkpoints it signed no longer verify either.
- A verifier trusts whoever holds a key in its key file: a signing key that was stolen forges everything. Keys in a key service are WP16.
