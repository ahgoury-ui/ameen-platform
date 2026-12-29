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

This prints the present value with a new key in front that begins to sign at `--from` (without it: in one hour). The key before it stays valid for one hour after that time, for a node whose clock is behind. A key whose time is over already gives up its private half and stays in `earlier`, so that what it signed goes on verifying.

1. Put the new value into the secret store in place of the old one.
2. **Restart every server before the time of `--from`**, one after the other. Until that time all of them sign with the earlier key, whichever value they have; from then on those with the new value sign with the new key.
3. Give whoever checks your ledgers offline the new public keys. This prints no private key:

```
node tools/make-signing-key.mjs --public signing-key.next > keys.json
```

**A server that still runs with the value of before, one hour after `--from`, signs checkpoints the others refuse** (`checkpoint_invalid`, naming the key and the time): in its value the earlier key has no end. Each ledger it wrote a checkpoint to is then refused for a purge until two operators [recover it](control-plane.md). Choose `--from` far enough ahead to restart everything, and look for `trust.signing_key.change_ahead` in the log of each server.

The tool writes no file. It reads the present value and prints the next one whole, so a run that is interrupted leaves what was there. **It refuses to print a value with which no key could sign for a time**, and names that time. Up to 8 keys that can sign and 32 earlier ones are kept. `--now <time>` lets it take another time for the present, to try a change beforehand.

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

Asked for in the other order, the tool refuses: `no Ed25519 key of the file could sign from … until …, when the next key begins`. With `--at` in the future the key keeps its private half and signs until then, if another key signs from that time on.

A key that is not to be believed at all is left out of the secret and of the public keys you hand on. Everything it signed is then unverifiable, and a restore refuses the ledgers it signed.

**What this does not do.** The time a signature is held against is written by whoever signs. Somebody who holds a stolen key signs with a time inside its validity. Inside a ledger that is found when anything was written before it later than the key's end, signed for or not: a key signs nothing behind that. It is **not** found when the holder of the key can also write to the database and nothing was signed with a later key since: they can then replace the records that no checkpoint signs for yet and add their own, all dated inside the time of the key. A ledger rewritten from its first record under a stolen key, with every time inside the key's validity, verifies offline; in the platform the remembered checkpoint stands against that. Ask for `--min-sequence`, and keep exports.

## The length of the value

The tool says how long the value is. It grows by about 3 KB with every key that moves to `earlier`, and secret stores take one secret up to a length of their own:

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
- Its list of keys is used for 30 seconds before it is asked again. Where a signature names a key that is not on the list, the service is asked once more at once, since it may have begun to use a new key; for at most 8 unknown key ids in those 30 seconds.
- While it is away, nothing is signed and nothing is checked: a due checkpoint is reported (`trust.checkpoint.failed`, with the ledger) and tried again, each ledger stops at its limit of records without a checkpoint, which is not raised, receipts are not written, and a receipt that is read is refused as unavailable, not as damaged.

## Limits

- One set of keys signs for all tenants. A signer that cannot sign stops all of them, each at its own limit.
- No adapter for a service outside exists, and none was tried against a real one.
- Nothing in the console changes a signing key.
- The time of a signature is the clock of the server that made it. Servers whose clocks differ by more than five minutes around the end of a key can write a ledger that does not verify.
- Pack signatures are another matter: [Packs](packs.md). Their keys have no time of validity.
