# 0010 — Ledger: what is hashed, how writers share a chain, where it is stored

Date: 2026-12-24. Work package: WP03.

## One stream per ledger

A tenant's ledger is the event stream `trust.ledger` in that tenant's storage, reached through the kernel's `StoragePort` only. A record's sequence is the stream's sequence. Entries, receipts, checkpoints and purge statements are all records of the one chain, so an auditor reads one trail and a verifier needs one file.

## A record

```
{ ledger, sequence, previous, recordedAt, kind, body, hash }
```

- `ledger` is `tenant/<tenant id>` or `platform`. It is inside every record, so a record of one tenant never passes as another's.
- `previous` is the `hash` of the record before, exactly as stored. For sequence 1 it is the genesis digest, `H("ameen.ledger-genesis-v1\n" + ledger)`.
- `hash` is `H("ameen.ledger-record-v1\n" + canonicalJson({ ledger, sequence, previous, recordedAt, kind, body }))`, with the kernel's `canonicalJson`.
- `kind` is `entry` (an `AuditEntry`), `receipt` (a signed kernel `Receipt`), `checkpoint` or `purge`.
- A record has exactly these seven fields. The verifier refuses any other field, because the hash would not cover it.

The labels separate the uses of a hash and of a signature: a record, a genesis digest, a checkpoint, a purge statement, an export header and a receipt can never be mistaken for one another. A receipt is signed over the canonical JSON of its body alone, as the kernel contract says; that text starts with `{` and so collides with none of the labels.

The body is stored after a pass through canonical JSON, so what is stored is plain data and is exactly what was hashed. A property with the value `undefined` is therefore absent from the stored record and from the returned receipt.

## Algorithm agility

Every digest names its algorithm (`{ alg, value }`), and every record names its own in `hash`. `previous` is copied from the predecessor with the predecessor's algorithm. So a chain changes algorithm at any record without a migration: new records are written with the configured `hashAlgorithm`, old ones keep theirs, and the verifier reads the algorithm from each value. It accepts every hash the registry knows unless told otherwise (`allowHashes`); to retire an algorithm, pass the list without it and the old records are reported as `algorithm_refused`.

Signatures name their algorithm and key id in the same way (decision 0011).

## Two writers, one chain

The storage port has no transaction across calls, but `events.append` takes `expectedSequence`. A writer links its records to the end it knows and appends with that sequence. If another writer got in first, the store answers `conflict`; the writer reads the new end, links again and repeats, up to twelve times, then fails with `unavailable`. Inside one process, appends to one ledger are queued, so they do not contend with each other. A fork is impossible: of two appends that name the same predecessor, the store accepts one.

A writer remembers the end of each chain it writes to, and reads it again after any failed append. An export never relies on what is remembered: it reads the end from the store, because another node may have written since.

Before a chain is continued from an end read from the store, that end is checked against its own hash, against the checkpoint remembered beside the stream, and against the furthest end this process has itself seen (decision 0014). A chain that fails one of these is not extended (`integrity_failed`): new records on top would bury the damage under a valid-looking link.

The caller of `append` gets the sequence and hash of its own record, also when many are written at once.

## The platform's ledger

`AuditLedgerPort.appendPlatform` records events that have no tenant. Those cannot go into a tenant's storage, and `PlatformStoragePort` has no event log. Trust therefore takes an optional `platformLog`: an event log with the promises of the kernel's `EventLog`, under the platform scope (`PlatformEventLog`, defined in trust). **Without one, `appendPlatform` rejects with `unavailable`.** The store does not offer such a log yet; it has to be added to the store and to `PlatformStoragePort` before the server needs it (WP04 records unknown credentials, WP09 wires it). The platform ledger has the same format, checkpoints, export and verifier as a tenant's.

## How trust is constructed

`createTrust(options)` wires the ledger, consent, requests and retention over one storage port and one signer. It is a factory, so the boundary check's naming rule (decision 0001) does not see it: only the composition root may call it, and review has to hold that.

## Limits

- Appends are at least once. If the store reports that it does not know whether an append took effect, the caller's retry may write the entry twice.
- Receipts are the exception: an id is written once (decision 0011).
- Between two checkpoints the records are protected by the chain only: whoever can rewrite the database can replace the records after the last checkpoint, and the next checkpoint would sign for them. The window is at most `maxUnsigned` records, and that bound holds only while the checkpoints and the witness are themselves in place: decision 0014 says what someone who can also delete those can do, and what would close it.
