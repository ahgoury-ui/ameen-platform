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

The limit is a setting of the node that writes, and nodes may differ: during a rolling change of the setting, or after it was lowered, a healthy ledger holds more unsigned records at its end than the node that looks at it would have left. That is not evidence of tampering. `ledger.verify` therefore reports it as a notice, and a purge goes ahead; the next record such a node writes comes with a checkpoint first. Only more than 1000 unsigned records, which no limit allows, is the finding `unsigned_tail`. A ledger written with checkpoints switched off (`checkpointEvery: 0`) can legitimately be longer than that without one; a node with a limit that takes it over reports the finding until a checkpoint is written, which its first append does (a retention run starts with one), or `ledger.checkpoint` on request. The price of the notice: someone who strips the checkpoints from a ledger of up to 1000 records and deletes the witness is no longer a finding, only that notice (decision 0014).

The last checkpoint record's sequence and hash are also kept beside the stream, in the tenant's key-value store: the witness. What it is used for, and what it cannot do, is decision 0014.

## The signer

```ts
interface LedgerSigner {
  sign(message: string): Promise<Signature | CompositeSignature>;
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}
```

It is asynchronous although the kernel signs in process today, so a key service or hardware signer (WP16) fits without a change to callers or to anything stored. Every signature carries its algorithm and key id; the verifier picks the key by both. `createLocalSigner(keys)` signs with one key plainly, and with several (Ed25519 and ML-DSA-65 where the runtime has it) as a kernel composite signature. After a rotation the earlier public keys are passed as `earlier`, so old checkpoints still verify.

**A local signer must hold an Ed25519 key.** One with an ML-DSA-65 key alone is refused when it is made. The verifier requires Ed25519 by default, in the ledger and in the offline tool, so such a signer's own ledger reported `checkpoint_invalid` and could never be purged. Deriving the required algorithms from the signer was the alternative; it was not taken, because the offline tool has no signer to ask and the two would then disagree about the same ledger. A deployment that wants ML-DSA-65 alone needs the default of both changed together, which is a decision for WP16. Another implementation of `LedgerSigner` (a key service) must keep the same rule.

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
| Checkpoints stripped from a stored ledger | `unsigned_tail`, when more than 1000 records follow the last valid checkpoint; a notice when more than this node's `maxUnsigned` do |

The same checks run on a stored ledger (`ledger.verify(scope)`), with the store's own bounds and the remembered checkpoint in place of the manifest.

## Receipts: an id is written once

`writeReceipt` first claims the id in the index (`trust.receipts`), with the digest of the body and the end of the ledger at that moment, and only then appends the signed receipt. The step that appends looks through every record since that end for the same id, and the append names the end it looked up to, so the store refuses it if anything was added in between and the step looks again. Of any number of writers of one id, in one process or several, exactly one record results.

- The same id with the same content returns the receipt that is stored, with its original signature. A caller whose write was rejected, or who never got the answer, repeats it.
- The same id with other content is refused with `conflict`, with one exception: a claim that is fifteen minutes old and has no receipt on the ledger was left by a write that failed after it claimed the id (the signer or the store failed, or the process stopped). Another content may then take the id over, after looking through every record since the claim. Without this, an action whose first receipt could not be written, and which is reported again with the timings of the new attempt, could never get a receipt under its id. A write that still holds a claim older than half that time checks that the claim is still its own before it appends, and is refused with `conflict` when it is not. An id that has a receipt stored under it is never given away, however old.
- A write that rejects has either stored nothing or stored the one receipt a repeat will return. Nothing is ever stored twice.
- `getReceipt` returns only what it has checked: the record's hash, that the content is the one the id was claimed for, and the signature under the signer's published keys. A receipt that fails is refused with `integrity_failed` and reported; the index entry is evidence and is not deleted.
- A claim whose write never happened leaves an index entry and no receipt: `getReceipt` answers "none", after looking through the records since the claim. Nothing removes such an entry before the id is written again, and each lookup of that id reads the records since the claim, up to the whole retained ledger. Lookups never delete (a lookup that deletes was the defect of the first version), and a sweep of old claims was left out as not worth a second writer of the index.
- A write that still holds a claim older than half the fifteen minutes and finds no receipt under the id checks the claim once more before it appends; when the id has gone to another content, it stores nothing and is refused with `conflict`.
- The id itself is never replaced by a digest (see the texts below): an id that starts with `ameen.text-digest-v1:` is refused. The first version of the bound replaced such an id, stored the receipt under a name it could not be found by, and every lookup and retry then failed.
- What remains of the take-over, second case: the original content is written again and finds its claim taken over while the other content has stored nothing yet; if the original then stores its receipt but the write of its own index entry fails, the index goes on naming the other content. The record is intact, and `getReceipt` rejects with `integrity_failed` for that id, because the content is not the one the index names. It fails closed and loud; repairing the index from the record would let whoever can write a record choose what the index says.
- What remains of the take-over: a write that stalls for more than the remaining half of the fifteen minutes between its check and its append, while another content takes the id over, can still store a second receipt under the id. A later lookup then fails with `integrity_failed` for that id instead of answering wrongly.

## Receipts: texts

A receipt of something that happened is never refused for the form of a text. Every text field takes what the kernel contract allows, which is any string: empty, long, or with a lone surrogate. Some of them are chosen by a caller from outside (`requestedActionId` is "the action id as it was asked for, whether or not such an action exists"), and a refusal to record them would let probing go without a receipt and leave an executed action without evidence because a reason was long. The structure is checked as before: exactly the fields of the stage, digests, timestamps, numbers, the kind of an actor.

The bound is on each text and so on the record: **a text longer than 1024 UTF-16 units is stored, signed and returned as `ameen.text-digest-v1:sha-256:<digest>:<length>`**, where the digest is of the text's JSON form (`JSON.stringify`, which also writes a lone surrogate as an escape) and the length is that of the text. Whoever holds the text can compute the same and compare. A text that itself starts with `ameen.text-digest-v1:` is replaced in the same way, so a stored text of that form is always a replacement and never what a caller sent. The receipt that `writeReceipt` returns is the stored one, with the replacement. The number of reasons in a decision is not bounded here; it is the policy engine's own. The receipt's `id` is the exception among the texts: it is the key the receipt is stored and found under and the writer's own choice, stays 1 to 256 well-formed characters, is never replaced, and must not start with `ameen.text-digest-v1:`.

Canonical JSON and the line check of an export handle an empty text and a lone surrogate (written as an escape) without special cases; a test writes both through a receipt, verifies the stored ledger and the export.

## Several nodes writing one tenant's ledger

Writers do not take turns. Each append names the sequence it continues from, the store lets one through, and the others read the end again and retry, twelve times, with a random wait that grows from 1 to 64 ms. That spreads writers that collide; it gives nobody a turn. A node that has to read the end from the store and sign a checkpoint (an export always does, an append does when a checkpoint is due or its cached end is stale) needs longer per attempt than a node that only appends from its cached end.

Measured in the third review, with a store that takes about a millisecond per call: **a node fails to append to, or to export, a tenant's ledger only while other nodes write to that same tenant with no pause between their appends, above roughly 100 appends per second for that tenant; it gets `unavailable`, which is retryable, and succeeds as soon as the others pause.** Below that rate, and on SQLite with four handles (600 appends, 10 exports, none refused), nothing was refused. The wait added in the second review did not change these figures much (11 instead of 13 of 200 appends refused with eight nodes; 9 or 10 of 10 exports refused beside a writer that never pauses). Other tenants are not affected, and nothing is forked or lost.

Turn-taking (a lease on the end of one tenant's ledger, held in the store, so that an export or a checkpoint gets its turn) is left to **WP09 (server)**: it is where several nodes and their workers first write for one tenant at once, it constructs the store adapters a lease has to be built on, and it can decide between a lease and routing one tenant's writes to one node. WP08 brings the load, but not the processes that share it.

## `tools/verify-ledger.mjs`

A thin command around `ExportVerifier` from `@ameen/trust`: it reads the export and the key file, and nothing else. It splits the export on line feeds itself; `node:readline` also splits on U+2028 and U+2029, and so cut a healthy record in two. It imports `node:fs`, `node:util` and `@ameen/trust`; a test pins that list. All hashing and signature checking goes through the kernel's registry, so the tool uses no `node:crypto` of its own. Exit codes: 0 verified, 1 not verified, 2 the check could not be made.

## Limits

- **An older, genuine export is a valid export.** Nothing in a file can show that a newer one exists. A verifier who knows how far the ledger should reach passes `--min-sequence`; the report states the last sequence and the export time.
- Records after the last checkpoint of a stored ledger are not signed for yet (decision 0010). An export has none.
- The verifier checks every receipt's signature and tenant, not its fields. The writer does: `writeReceipt` refuses a body that lacks a field its stage and outcome have in the kernel contract, or carries one they do not have, at the top level and inside `action`, `policy`, `confirmation`, `mandate`, `execution`, `timings` and `actor`. The type alone was not enough: a caller that went around it could have had raw arguments signed into a ledger that cannot drop a single record. What stays possible is free text in the fields that are text (a reason's message, an executor target), up to 1024 characters each; callers answer for those.
- There is no key revocation and no validity period. A verifier accepts a signature under any key in its key file, whenever it was made: an earlier key that was stolen signs new records as well as old ones. Until a key service (WP16) gives keys a period of validity that a checkpoint can be held against, the only way to stop trusting a key is to remove it from the published file, and then the checkpoints it signed no longer verify either. Since WP16 a key can carry that period: [0118](0118-signing-service-and-edge.md).
- A verifier trusts whoever holds a key in its key file: a signing key that was stolen forges everything. Keys in a key service are WP16: the port for one is in [0118](0118-signing-service-and-edge.md).
