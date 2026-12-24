# 0011 — Checkpoints, the export format and the offline verifier

Date: 2026-12-24. Work package: WP03.

## What a checkpoint signs

A checkpoint is a record of the chain. Its body is a statement and a signature over it:

```
statement = { ledger, sequence, hash, createdAt }      // the record before the checkpoint, and that record's hash
message   = "ameen.ledger-checkpoint-v1\n" + canonicalJson(statement)
```

Because every record contains the hash of its predecessor, one signature over the last hash signs for the whole chain before it. The verifier requires the statement to name exactly the position the checkpoint stands at.

When: after every `checkpointEvery` records (default 100), on request (`ledger.checkpoint`), before every export and with every purge. A checkpoint that is due and cannot be signed does not undo the append it followed; it is reported through `onCheckpointFailure` and tried again with the next append.

The last checkpoint's sequence and hash are also kept beside the stream, in the tenant's key-value store. A stored ledger that ends before it was cut short (`truncated`), also when the store claims it never had more.

## The signer

```ts
interface LedgerSigner {
  sign(message: string): Promise<Signature | CompositeSignature>;
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}
```

It is asynchronous although the kernel signs in process today, so a key service or hardware signer (WP16) fits without a change to callers or to anything stored. Every signature carries its algorithm and key id; the verifier picks the key by both. `createLocalSigner(keys)` signs with one key plainly, and with several (Ed25519 and ML-DSA-65 where the runtime has it) as a kernel composite signature. After a rotation the earlier public keys are passed as `earlier`, so old checkpoints still verify.

By default the verifier requires Ed25519. Every further component the runtime can check must also be valid (the kernel's composite rule); one it cannot check is reported as a notice. `requireAlgorithms` raises the bar, for example to both algorithms. This is what "post-quantum-ready" means here: the second signature is written and checked where the runtime supports it, and its absence is visible.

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

The same checks run on a stored ledger (`ledger.verify(scope)`), with the store's own bounds and the remembered checkpoint in place of the manifest.

## `tools/verify-ledger.mjs`

A thin command around `ExportVerifier` from `@ameen/trust`: it reads the export line by line and the key file, and nothing else. It imports `node:fs`, `node:readline`, `node:util` and `@ameen/trust`; a test pins that list. All hashing and signature checking goes through the kernel's registry, so the tool uses no `node:crypto` of its own. Exit codes: 0 verified, 1 not verified, 2 the check could not be made.

## Limits

- **An older, genuine export is a valid export.** Nothing in a file can show that a newer one exists. A verifier who knows how far the ledger should reach passes `--min-sequence`; the report states the last sequence and the export time.
- Records after the last checkpoint of a stored ledger are not signed for yet (decision 0010). An export has none.
- The verifier checks every receipt's signature and tenant, not that a receipt has the fields its stage requires; that is the kernel type's job at the writer.
- A verifier trusts whoever holds a key in its key file: a signing key that was stolen forges everything. Keys in a key service are WP16.
