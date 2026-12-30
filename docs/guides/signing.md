# Signing keys

The platform signs the checkpoints of every ledger, each receipt, and what leaves it signed: exported ledgers, packs of evidence, archives of tenants and configuration bundles. One set of keys does this for all tenants. Reasons: [0118](../decisions/0118-signing-service-and-edge.md), [0011](../decisions/0011-checkpoints-export-verifier.md).

A signature is made with Ed25519 and, where the runtime has it and the keys hold one, with ML-DSA-65 as well: this is what "post-quantum-ready" means for signatures here. See [two signatures](#two-signatures) for what a check demands of them.

**Every signature names the time it was made at** (`signedAt`), by the clock of the server that made it, and that time is signed with the message. It is the time a key is held against, never the time of the event the message is about: a receipt that is completed days after its request is signed with the key of the day it is written. What was signed before signatures named a time is held against the time its own statement gives.

## What you set

`SIGNING_KEY_REF` leads to the secret with the keys, as before. **Required when `APP_ENV=production`.** Every recipe makes it on its first run and gives it to the servers and to the restore. Nothing new is set for this guide.

```
node tools/make-signing-key.mjs --kid ledger-2026-12 > signing-key
```

The secret has one of two forms. Both are read; the first is what every deployment has had so far.

| Form | What it holds |
|---|---|
| `[ { alg, kid, pkcs8 }, … ]` | private keys without a time of validity. One per algorithm signs: of several of one algorithm the first |
| `{ "keys": [ … ], "earlier": [ … ] }` | `keys`: private keys, each with `notBefore` and `notAfter` where it has them. `earlier`: public keys (`spki`) of keys that were taken out, with their times |

A key with a time signs only at moments inside it, and a signature under it counts only when the signature was made inside it. A key without one has no bound. Of several keys that are valid at a moment, the one whose time began last signs. A server whose secret holds no Ed25519 key that is valid now does not start, and says the time. A start also says when a later key lies ahead (`trust.signing_key.change_ahead`), when there is a time ahead in which no key of the file signs (`trust.signing_key.gap`), and when the last key ends (`trust.signing_key.ends`): in such a time nothing is signed, and each ledger stops when it reaches its limit of records without a checkpoint.

## A new key

```
node tools/make-signing-key.mjs --after signing-key --kid ledger-2027-06 --from 2027-06-01T00:00:00Z > signing-key.next
```

This prints the present value with a new key in front that begins to sign at `--from` (without it: in one hour). Where no key of the value can sign any more, because the last one has ended, leave `--from` out: the new key then begins at once, the tool says so, and a later beginning is refused, since nothing would be signed until then. The key before it stays valid for one hour after that time, for a node whose clock is behind. A key whose time is over already gives up its private half and stays in `earlier`, so that what it signed goes on verifying.

1. Put the new value into the secret store in place of the old one.
2. **Restart every server before the time of `--from`**, one after the other. Until that time all of them sign with the earlier key, whichever value they have; from then on those with the new value sign with the new key.
3. Give whoever checks your ledgers offline the new public keys. This prints no private key:

```
node tools/make-signing-key.mjs --public signing-key.next > keys.json
```

**A server that still runs with the value of before, one hour after `--from`, signs checkpoints the others refuse** (`checkpoint_invalid`, naming the key and the time): in its value the earlier key has no end. Each ledger it wrote a checkpoint to is then refused for a purge until two operators [recover it](control-plane.md). Choose `--from` far enough ahead to restart everything, and look for `trust.signing_key.change_ahead` in the log of each server.

The tool writes no file. It reads the present value and prints the next one whole, so a run that is interrupted leaves what was there. **It refuses to print a value with which no key could sign for a time**, and names that time. Up to 8 keys that can sign and 32 earlier ones are kept. `--now <time>` lets it take another time for the present, to try a change beforehand. An option that means nothing in the mode it is given with is refused, and nothing is printed: `--from` belongs to `--after`, `--at` to `--retire`.

## Taking a key out

For a key that somebody else may hold. The key that signs today cannot be taken out before another one signs, so there are two steps, in this order:

```
node tools/make-signing-key.mjs --after signing-key --kid ledger-2027-06b --from 2027-06-03T14:30:00Z > signing-key.next
```

Choose `--from` as near as you can put the value in place and restart every server. Then, **after that time**, with the value that is now in place:

```
node tools/make-signing-key.mjs --retire signing-key --kid ledger-2027-06 --at 2027-06-03T14:00:00Z > signing-key.next
```

`--at` is the moment from which the key is not to be believed (without it: now). Put this value in place and restart the servers once more. The key has lost its private half, and what was signed with it after `--at` no longer verifies, also what your own servers signed in that time; the ledgers concerned show `checkpoint_invalid` or `receipt_invalid` and are recovered by two operators. Hand the public keys on again (`--public`).

**What the two operators see and accept.** Up to 200 findings are listed one by one. Where there are more, the same findings are also given as runs (`runs`): all findings of one kind and one cause, with the first and the last record they are on, how many there are, how many of them are not in the list, and the first of them in full. A recovery accepts the runs, each tied to every record it was found on; so a ledger that went on signing for a long time before the theft was noticed is recovered in one step. One record of a run changed afterwards, or one more of that kind, is new damage. More than 200 runs, or findings that belong to no record, cannot be accepted: then a restore is what is left. A purge that later removes the front of a run says in its signed statement what is left of it.

**A receipt that was accepted this way stays what it is.** The ledger verifies and goes on, and the receipt is on record in it, but asking for that receipt by its id answers `integrity_failed`: it was signed when its key was no longer to be believed, and no recovery makes it a valid receipt. Requests that hold such a receipt show that error; what the action did is in the system it was sent to.

**A known limit: a receipt that is wrong in two ways is accepted by no recovery.** A record on which two things of one kind are found, for one a receipt that names another tenant than its ledger and whose signature does not hold either, cannot be told from two records in one place, so nothing found on it is tied to it and no recovery accepts it. A recovery of such a ledger accepts the rest and the ledger still does not verify: restore it from a backup that verifies.

Asked for in the other order, the tool refuses: `no Ed25519 key of the file could sign from … until …, when the next key begins`. With `--at` in the future the key keeps its private half and signs until then, if another key signs from that time on.

A key that is not to be believed at all is left out of the secret and of the public keys you hand on. Everything it signed is then unverifiable, and a restore refuses the ledgers it signed.

**What this does not do.** The time a signature is held against is written by whoever signs. Somebody who holds a stolen key signs with a time inside its validity. Inside a ledger that is found where a valid signature made five minutes or more after the key's end stands before theirs: a key signs nothing behind that, and a recovery does not change it. It is **not** found when nothing was signed with a later key since, or when the holder of the key can also write to the database and replaces what stands there: the records behind the last checkpoint are covered by no signature, and the time a record says it was written at is not held against a key, because whoever writes to the database sets it. A ledger rewritten from its first record under a stolen key, with every time inside the key's validity, verifies offline; in the platform the remembered checkpoint stands against that. Ask for `--min-sequence`, and keep exports.

## Clocks

The time of a signature is the clock of the server that made it, and the rule above reads those times. What it costs a ledger nobody tampered with:

- **Nothing**, while every server's clock is within five minutes of the others around a change of keys. A clock that was wrong at another time, by any amount, changes nothing at later changes, and the time a record says it was written at is never held against a key.
- **A signature made at a wrong time** is one finding if its key later gets an end before that time: a checkpoint a server signed while its clock said next year, under a key that ends this year.
- **A clock that runs ahead past the beginning of the next key** while that key is already in the value makes the server sign with the next key; when the clock is put right it signs with the present key again, and what it signs then stands behind a later signature and is reported, until the real change. The same holds for a server whose clock falls back behind the end of a key after the change.

In each case the findings name the key and the times, two operators accept them with one recovery, and they do not come back at later changes of keys, unless the wrong time also lies past the end of the next key: what a recovery accepted stays accepted, whatever is signed later, but a signature that the next key made at a time after its own end is one more finding once that key has its end, and is accepted by a recovery then. **Recover such a ledger after the change, when the next key signs.** Before that the server still signs with the key that is reported, each signature is one more finding, and a recovery signed with that key is refused with the rest. Keep the clocks of the servers set by the same source.

## The length of the value

The tool says how long the value is. How long that is depends on the runtime that makes the key: a private ML-DSA-65 key is written either as its seed alone (54 bytes) or with the key worked out from it (4098 bytes), and both forms are read by every runtime that has the algorithm, so a key made on one machine works on another. Measured with the tool:

| | first value | after one change | each further change | warning at 20 000 bytes | over 25 000 bytes |
|---|---|---|---|---|---|
| long form (Node 24.11 with OpenSSL 3.5.4) | 5.6 KB | 11.4 KB | +2.9 KB | at the 4th change | at the 6th |
| seed alone (expected of the Node of the image, 24.24; reckoned, not measured there) | 0.2 KB | 0.6 KB | +2.9 KB | at the 8th change | at the 10th |

The growth is the public half of the key that moves to `earlier`, which is the same in both forms. Secret stores take one secret up to a length of their own:

- Azure Key Vault: "a maximum size of 25 KB each" (<https://learn.microsoft.com/en-us/azure/key-vault/secrets/about-secrets>)
- AWS Secrets Manager: secret value size 65,536 bytes (<https://docs.aws.amazon.com/secretsmanager/latest/userguide/reference_limits.html>)
- Google Secret Manager: payload size 64 KiB (<https://docs.cloud.google.com/secret-manager/quotas>)

Looked up on 2026-12-30. From 20 000 bytes on the tool warns. An earlier key of which nothing that you still keep was signed can be left out:

```
node tools/make-signing-key.mjs --forget signing-key --kid ledger-2026-12 > signing-key.next
```

**What that key signed no longer verifies with this value**: records of a ledger that retention has not removed yet, a backup that is restored, an export, a pack or an archive that is checked with the keys of the platform. Keep its public key (`--public`, before you forget it) with whatever you keep of that time. A key that can still sign is not forgotten.

## Checking offline

`npm run verify:ledger -- <file> --keys keys.json` ([Trust](trust.md), [Evidence](evidence.md)) takes the public keys with their times and holds every checkpoint, purge, recovery and receipt, the header of the export, and a pack or an archive against them. A key file from before, without times, works as it did. A key file with a time that cannot be read is refused (exit 2), and does not count as a key without a bound. A signature that names a time of signing which cannot be read is not valid. The tool of a release before this one does not verify what this one signs: use the tool of the release that made the file, or a later one.

## Two signatures

- Ed25519 must be there and valid. Every further part that the checking runtime has the algorithm for must be valid too.
- Where one of two parts was taken off, what is left is no valid signature.
- A signature that has no ML-DSA-65 part, while you gave a trusted ML-DSA-65 key, verifies, and a note names the first such record.
- `--require ed25519,ml-dsa-65` makes that a failure. The platform's own checks do not ask for it.
- A runtime without ML-DSA-65 signs with Ed25519 alone and logs `trust.signing_key.classical_only` once; it leaves an ML-DSA-65 key of the secret out and logs `trust.signing_key.skipped`. It checks the Ed25519 part of what others signed twice and says that the other part was not checked.

## A signing service outside the platform

The keys can be held by a service of yours in place of the secret: the kernel's `SigningServicePort` (`keys()`, `sign(keys, message)`). The platform has no adapter for a particular service and calls none. A program that starts the server gives one: `startServer({ signing })`.

- The platform checks every answer under the service's public keys before it stores anything with it. An answer that is not a valid signature by exactly the keys that were asked for signs nothing (`signature_invalid`).
- Whatever the service fails or refuses with, it counts as away (`unavailable`): nothing it says is taken for damage of a ledger.
- The service is waited for 10 seconds. **After it did not answer it is not asked for a while**: 10 seconds, then twice as long each time, up to a minute. One caller in that time waits; the others are told at once that it is away. So a service that hangs does not hold every record of every tenant for 10 seconds; it also means that a service that is back is used again only when the pause is over.
- Its list of keys is used for 30 seconds before it is asked again. Where a signature names a key that is not on the list, the service is asked once more, since it may have begun to use a new key: once for each such id, and at most once in 3.75 seconds, however many ids somebody makes up. A key that is new is therefore known after that time at the latest. The list a server holds stays in force while the service does not answer such a question: it goes on checking what names keys it knows. What names the key that was asked for is answered with `unavailable` until the service has been asked again, never as a damaged ledger, since the key may be a new one.
- While it is away, nothing is signed and nothing is checked: a due checkpoint is reported (`trust.checkpoint.failed`, with the ledger) and tried again, each ledger stops at its limit of records without a checkpoint, which is not raised, receipts are not written, and a receipt that is read is refused as unavailable, not as damaged.

## Limits

- One set of keys signs for all tenants. A signer that cannot sign stops all of them, each at its own limit.
- No adapter for a service outside exists, and none was tried against a real one.
- Nothing in the console changes a signing key.
- The time of a signature is the clock of the server that made it. Servers whose clocks differ by more than five minutes around a change of keys write signatures that are reported, and that two operators accept once: see [Clocks](#clocks).
- A server of a version before this one cannot check what this one signs: see [Deploy](deploy.md#versions-side-by-side).
- Pack signatures are another matter: [Packs](packs.md). Their keys have no time of validity.
