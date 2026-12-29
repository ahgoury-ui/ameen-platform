# Signing keys

The platform signs the checkpoints of every ledger, each receipt, and what leaves it signed: exported ledgers, packs of evidence, archives of tenants and configuration bundles. One set of keys does this for all tenants. Reasons: [0118](../decisions/0118-signing-service-and-edge.md), [0011](../decisions/0011-checkpoints-export-and-verifier.md).

A signature is made with Ed25519 and, where the runtime has it and the keys hold one, with ML-DSA-65 as well: this is what "post-quantum-ready" means for signatures here. See [two signatures](#two-signatures) for what a check demands of them.

## What you set

`SIGNING_KEY_REF` leads to the secret with the keys, as before. **Required when `APP_ENV=production`.** Every recipe makes it on its first run (`tools/make-signing-key.mjs`) and gives it to the servers and to the restore. Nothing new is set for this guide.

The secret has one of two forms. Both are read; the first is what every deployment has had so far.

| Form | What it holds |
|---|---|
| `[ { alg, kid, pkcs8 }, … ]` | private keys without a time of validity. One per algorithm signs: of several of one algorithm the first |
| `{ "keys": [ … ], "earlier": [ … ] }` | `keys`: private keys, newest first, each with `notBefore` and `notAfter` where it has them. `earlier`: public keys (`spki`) of keys that were taken out, with their times |

A key with a time signs only at moments inside it, and what it signed counts only when the time of what it signed is inside it. A key without one has no bound. A server whose secret holds no Ed25519 key that is valid now does not start, and says the time. A start also says when a later key lies ahead (`trust.signing_key.change_ahead`) and when the last key ends (`trust.signing_key.ends`): after that moment nothing is signed, and each ledger stops when it reaches its limit of records without a checkpoint.

## A new key

```
node tools/make-signing-key.mjs --after signing-key --kid ledger-2027-06 --from 2027-06-01T00:00:00Z > signing-key.next
```

This prints the present value with a new key in front that begins to sign at `--from` (without it: in one hour). The key before it stays valid for one hour after that time, for what was on its way and for a node whose clock is behind. A key whose time is over already gives up its private half and stays in `earlier`, so that what it signed goes on verifying.

1. Put the new value into the secret store in place of the old one.
2. **Restart every server before the time of `--from`**, one after the other. Until that time all of them sign with the earlier key, whichever value they have; from then on those with the new value sign with the new key.
3. Give whoever checks your ledgers offline the new public keys: `node tools/make-signing-key.mjs --public signing-key.next > keys.json`. This prints no private key.

**A server that still runs with the value of before, one hour after `--from`, signs checkpoints the others refuse** (`checkpoint_invalid`, naming the key and the time). Each ledger it wrote a checkpoint to is then refused for a purge until two operators [recover it](control-plane.md). Choose `--from` far enough ahead to restart everything, and look for `trust.signing_key.change_ahead` in the log of each server.

The tool writes no file. It reads the present value and prints the next one whole, so a run that is interrupted leaves what was there. Up to 8 keys that can sign and 32 earlier ones are kept.

## Taking a key out

```
node tools/make-signing-key.mjs --retire signing-key --kid ledger-2026-12 --at 2027-06-03T14:00:00Z > signing-key.next
```

The key loses its private half and is valid only up to `--at` (without it: now). Use it for a key that somebody else may hold, with the moment from which it is not to be believed. What it signed with a later time no longer verifies, also what your own servers signed with it after that moment; the ledgers concerned show `checkpoint_invalid` and are recovered by two operators. The only Ed25519 key that can sign is not taken out: make the next one first.

A key that is not to be believed at all is left out of the secret and of the public keys you hand on. Everything it signed is then unverifiable, and a restore refuses the ledgers it signed.

**What this does not do.** The time a signature is held against is the time written in what was signed, and whoever signs writes it. Somebody who holds a stolen key signs with a time inside its validity. Inside a ledger that is found when anything was signed later than the key's end before it: a key signs nothing behind that. A ledger rewritten from its first record under a stolen key, with every time inside the key's validity, verifies offline; ask for `--min-sequence`, and keep exports.

## Checking offline

`npm run verify:ledger -- <file> --keys keys.json` ([Trust](trust.md), [Evidence](evidence.md)) takes the public keys with their times and holds every checkpoint, purge, recovery and receipt, the header of the export, and a pack or an archive against them. A key file from before, without times, works as it did. A key file with a time that cannot be read is refused (exit 2), and does not count as a key without a bound.

## Two signatures

- Ed25519 must be there and valid. Every further part that the checking runtime has the algorithm for must be valid too.
- Where one of two parts was taken off, what is left is no valid signature.
- A signature that has no ML-DSA-65 part, while you gave a trusted ML-DSA-65 key, verifies, and a note names the first such record.
- `--require ed25519,ml-dsa-65` makes that a failure. The platform's own checks do not ask for it.
- A runtime without ML-DSA-65 signs with Ed25519 alone and logs `trust.signing_key.classical_only` once; it leaves an ML-DSA-65 key of the secret out and logs `trust.signing_key.skipped`. It checks the Ed25519 part of what others signed twice and says that the other part was not checked.

## A signing service outside the platform

The keys can be held by a service of yours in place of the secret: the kernel's `SigningServicePort` (`keys()`, `sign(keys, message)`). The platform has no adapter for a particular service and calls none. A program that starts the server gives one: `startServer({ signing })`.

- The platform checks every answer under the service's public keys before it stores anything with it. An answer that is not a valid signature of the keys that were asked for signs nothing (`signature_invalid`).
- The service is waited for 10 seconds; then it counts as away (`unavailable`). Its list of keys is used for 30 seconds before it is asked again.
- While it is away, nothing is signed and nothing is checked: a due checkpoint is reported (`trust.checkpoint.failed`, with the ledger) and tried again, each ledger stops at its limit, receipts are not written, and a receipt that is read is refused as unavailable, not as damaged.

## Limits

- One set of keys signs for all tenants. A signer that cannot sign stops all of them, each at its own limit.
- No adapter for a service outside exists, and none was tried against a real one.
- Nothing in the console changes a signing key.
- Pack signatures are another matter: [Packs](packs.md). Their keys have no time of validity.
