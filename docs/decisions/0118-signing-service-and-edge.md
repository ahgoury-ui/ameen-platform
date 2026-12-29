# 0118 — A signing service, keys with a time, and the key exchange at the edge

Date: 2026-12-29. Work package: WP16, part B. How to use it: the guides [Signing keys](../guides/signing.md) and [The key exchange at the edge](../guides/edge.md). It takes up what decisions 0005 and 0011 left to this package.

## The signer is a service behind a port

`SigningServicePort` in the kernel, beside `KeyServicePort` and in its style: `keys()` gives the public keys the service signs with and those it still vouches for, each with its time of validity; `sign(keys, message)` signs with the keys it is asked for, one per algorithm, plainly with one and as a composite signature (0005) with several. The service never gives a private key out. `createLocalSigningService` is the one in this process, for the offline defaults and for every recipe; a service outside comes only through the port, is given to the server by whoever starts it (`startServer({ signing })`), and no adapter for a particular one is written: no vendor SDK and no real call. A stand-in for one is in the tests.

`createServiceSigner` in trust makes the `LedgerSigner` that everything already used, so no caller and nothing stored changed.
- **The service is not believed.** Its answer is checked under the public keys before anything is stored with it: the keys that were asked for, each part valid, nothing left out. A wrong answer is `signature_invalid` and signs nothing. Without this a checkpoint that does not verify would be stored, and a ledger with one cannot be purged until two operators accept it.
- **It is waited for 10 seconds**, for its keys and for a signature, as the key service is (0117); then it counts as away (`unavailable`). The list of keys is used for 30 seconds; everybody who waits for the same list is told the same, and the next call asks again.
- **Whatever goes wrong signs nothing, and the ledger does what it did before for a checkpoint that cannot be written** (0011): a due checkpoint is reported with its ledger and tried again with the next append, and the record that would lie further than `maxUnsigned` from the last checkpoint is refused with `unavailable`. A receipt is never stored unsigned.
- *One signer for all tenants* stays. A signer that is away therefore stops every tenant, each at its own limit. A key per tenant was not taken: the checkpoints of the platform's own ledger, the offline check and the restore would each need every tenant's key, and the trust in a signature would be no greater, since one service holds them all.
- *Serving the last list of keys while the service is away* was not taken: a key the service has withdrawn would go on being believed for as long as somebody keeps the service away. While the service does not answer, nothing is signed and nothing is checked; a receipt that is read then is refused with `unavailable` and is not reported as damage, which the first version of this would have done.
- *A key that sits in the list of an algorithm this runtime lacks* is left out when keys are read for checking, in the platform and offline. A part of a signature made with it is named as not checked, or refused where it is required. Before, such a key in the list stopped the whole check.
- An adapter for a service outside makes each part of a composite over the text 0005 fixes (`ameen.composite-v1`, the algorithms in order with commas, the message, each on its own line). One that gets this wrong signs nothing, because its answer does not verify.

**What goes through the port:** checkpoints, purge statements, recovery statements, receipts, the header of an exported ledger, packs of evidence and archives of tenants (signed parcels), configuration bundles of tenants, and the evaluation reports of the model lifecycle; also the restore, which checks ledgers with the same keys. **What does not:** signatures of packs. A pack is signed by its publisher before a release, with keys of the publisher (`tools/sign-packs.mjs`), and the platform only checks it; nothing was changed there, and packs verify as before. The sandbox for trying a connector and the examination of a model sign with keys made for that run in the process, through the same port.

## Keys have a time of validity

A key record may carry `notBefore` and `notAfter` (UTC). A signature under such a key counts only for a statement whose own time lies from `notBefore` on and before `notAfter`. The time is the one the statement itself names and the signature covers: `createdAt` of a checkpoint, `purgedAt`, `recoveredAt`, `timings.recordedAt` of a receipt, `exportedAt` of an export or a bundle, `madeAt` of a parcel or a report. The signer is told that time and signs with the key valid at it, so what it writes is valid by construction; of several valid keys of an algorithm the one whose validity began last signs.
- **A key without a time has no bound**, as every key had so far. Ledgers, exports, packs of evidence, archives and bundles made before, and key files written before, verify exactly as they did. A time that cannot be read is refused, where keys are read: it never counts as no bound.
- **A key signs nothing behind what was signed after its end.** The time in a statement is written by whoever signs. Somebody who holds a key that was retired gives their forgery an earlier time. So a ledger is also held against its own order: a signature under a key whose validity ended is a finding when a signature earlier in the chain names a time more than five minutes after that end. Five minutes is what the clocks of two nodes may differ by; the tool lets an earlier key stay valid for an hour after the next one began.
- **Where the times come from.** From the secret of `SIGNING_KEY_REF`, or from the signing service; never from the database, an export or a parcel. The keys inside an export are a convenience as before.
- **The secret keeps its form** (a list of private key records, without times) and gets a second one: `{ "keys": [...], "earlier": [...] }`, the keys that can sign with their times, newest first, and the public keys of those that were taken out. So no recipe got a new setting. `tools/make-signing-key.mjs` makes the next key (`--after`), takes one out (`--retire`) and prints the public half for whoever checks offline (`--public`).
- **A change at a set time, not at a restart.** The new key begins to sign at a time that lies ahead, on every node that has the new file, by its own clock; a node that still has the old file signs with the earlier key, which is valid for an hour more. *Switching when a node restarts* was not taken: for the length of a rolling restart the nodes that are not yet restarted would meet checkpoints under a key they do not know, and report every ledger they read as damaged.
- A crash half-way through a change of keys leaves the old secret or the new one: the tool prints a whole value and writes nothing itself.

**What a time of validity does not do.** A key that was stolen while it was valid signs everything with a time inside its validity, and a ledger rewritten from its first record under that key verifies offline; in the platform the remembered checkpoint (0014) stands against it, offline `--min-sequence`. Taking the key out with the time of the theft (`--retire --at`) ends that for every later time, and makes what the genuine signer signed with it after that time unverifiable too, which two operators accept by a recovery. Receipts and whatever else carries a time of its own are held against that time and are not part of the order of the chain beyond what is said above.

## Two signatures

A checkpoint, and everything else the signer signs, carries Ed25519 and ML-DSA-65 where the runtime has ML-DSA-65 and the signer holds such a key valid at that time. Where not, it carries Ed25519 alone, and that is recorded: the signer says once per process why (`trust.signing_key.classical_only` with `classical_only.runtime` or `classical_only.no_key`), and a private key the runtime cannot use is named when the secret is read (`trust.signing_key.skipped`). *Refusing to start without ML-DSA-65* was not taken: rule 13 asks for degrading with a notice.

**What a verifier demands**, in the platform and offline, unchanged from 0011 and now tested from both sides:
- Ed25519 must be there and valid. Every further part the runtime can check must be valid too.
- A part taken off a composite signature makes the rest invalid, also for a verifier that asks for Ed25519 alone: each part signs the list of all algorithms.
- A signature that never had an ML-DSA-65 part, although the verifier was given a trusted ML-DSA-65 key, is valid and is pointed out in a notice with the first such record.
- `requireAlgorithms`, offline `--require ed25519,ml-dsa-65`, makes the absence a finding.

**This is what post-quantum-ready means here, and no more:** the second signature is written and checked where it can be. The platform's own checks do not demand it, so somebody who could forge Ed25519 could write checkpoints the platform accepts with a notice; whoever needs the second signature to count checks an export with `--require ed25519,ml-dsa-65`. *A setting that makes the platform demand both* was put off: it must not be switched on while one node of a deployment runs without ML-DSA-65, and every ledger written before would need its own answer. The composite form is our own (0005), not the IETF draft.

## The key exchange at the edge

TLS ends in front of the platform, at something the recipe brings or the operator owns. `tools/check-edge.mjs <host>` asks it from outside: it opens a TLS 1.3 connection that offers X25519MLKEM768 and no other group. Exit 0 when the handshake completes, 1 when the edge answers TLS with other groups and refused that one, 2 when the check could not be made, which is neither answer: nobody there, a certificate that is not trusted (the answer would be about whoever answered), or a node that cannot offer the group. It is in the image. Its tests run it against an edge with the group, one without (it fails), and nobody.

What each recipe's edge offers, as its maker says on 2026-12-29, is in the guide with the sources. In short: Compose and the machine with systemd bring Caddy, which offers it by default and was asked here; the chart, on Kubernetes and OpenShift, makes no edge, so the cluster's own decides, and the notes of the chart say so; the module for AWS names a security policy that offers it, and a test fails with one that does not; Google's load balancer offers it by default; for the ingress of Azure Container Apps Microsoft documents nothing, so the module promises nothing and says so.

- *Setting `curves` in the Caddyfile* was not taken: Caddy's own list has the group already, and a list of ours would have to be kept current by hand.
- *Refusing to start behind an edge without the group* is not possible: the server does not see the handshake.
- The claim is "post-quantum-ready" for the key exchange of the connection between a client that offers the group and the edge. Certificates and their signatures are classical everywhere, the connection from the edge to the server is the recipe's own, and a client that does not offer the group gets a classical exchange.

## Handed over from part A

A restore names the first record of a ledger that does not open by the number it has, counted from the first record the store still holds, and gives no number where records are missing before it or the one behind it does not open either. The line about the platform's own ledger says that the keys may be the wrong ones. Two sentences that said the last records of a ledger are read before each new one now say when they are: before a server first writes to the ledger, and again when it has dropped what it holds of its end.

## Limits

- No adapter for a signing service outside is written, and none was called. The port, the checks on its answer and the failure rules are tested with a stand-in.
- With a service outside, the public keys a server shows in `modules.signerKeys` are those of its start.
- A node that still runs with the secret of before, after the earlier key's time is over, writes checkpoints the other nodes refuse (`checkpoint_invalid`, with the key and the time). Each ledger it wrote to then needs a recovery by two operators. A start says when a change lies ahead and when the last key ends; nothing stops a node that was never restarted.
- The time of validity is held against the time a statement names, which the signer writes. See "What a time of validity does not do".
- The platform has no route by which staff change a signing key: it is the secret and the tool.
- The edge script says what one edge did for one connection. It does not look behind the edge, and it was run here against Caddy only; the clouds, OpenShift and ingress controllers are stated from their makers' documents.
