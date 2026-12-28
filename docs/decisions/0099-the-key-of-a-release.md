# 0099 — The key of a release

Date: 2026-12-28. Work package: WP14, part A.

**Context.** The packs of this repository are signed with a development key whose private half is public (decision [0035](0035-pack-signatures-and-keys.md)). Production refuses it. A release needs a key of its own.

**Decision.**

1. The owner makes the key once, on their own machine: `npm run make:pack-key -- --private <file outside the repository> --public <file>`. It has a private and a public half in each of two algorithms, `ed25519` and `ml-dsa-65`. The program writes the private file itself, over nothing that is there, with rights for its owner alone, and leaves no half when it fails. It was first sent to the output: `npm run` prints lines of its own there, and the shell makes the file readable for everybody. The private half goes into the secret store of whoever makes releases, and the file is deleted.
2. The build of the image gets it as a secret of the build (`PACKS=release`, `--secret id=pack_key`), and its id as an argument (`PACK_KEY_ID`). A builder does not count a secret among the things that make a step another one, so after a change of the key it would go on using the packs the old one signed. The id is made from the public halves, not from the name; the step refuses a key with another id, and the image says it in the label `ameen.pack-key`. It is there for one step, after everything was copied, and is in no layer. `sign-packs --release` refuses to sign without a key of its own, with half of one, and with the development key.
3. The public half is published with the release, beside the image and not only in it. The operator names the file in `PACKS_TRUSTED_KEYS`.

The release workflow does not give the key to the build: a job of its own signs the packs before (decision [0105](0105-how-a-release-is-made.md)). `PACKS=release` is for an image an operator builds.

**Why the image does not bring the public key along.** A key that comes with what it signed shows that the two fit together, and not who made them. Whoever could change the image could change the key in it.

**How production refuses the development key** was there before and is now held from end to end: with only the release key trusted, packs with the development signature are refused (`signature_invalid`); a file of trusted keys that names the development key is refused by itself, whatever name it is given there. An image built without `PACKS=release` therefore does not start in production.

**Both halves are asked for.** In production a pack must be signed in every algorithm the trusted keys name, as far as the runtime has it. Without that rule, a pack signed with `ed25519` alone would be accepted although the operator trusts both, and the second signature would protect nobody. Where the runtime has no `ml-dsa-65`, the loader's notice goes to the log and to the ledger. An older key with one algorithm can therefore not stand beside a new one with two: its packs would lack the other signature.

**A new key.** Put its public half into the file of trusted keys beside the old one, on every node, then bring the release that is signed with it, then take the old one out.

**A lost key** is replaced in the same way. **A key somebody else may have** is taken out of the file of trusted keys first: the packs it signed are then refused at the next start, so have a release with the new key ready.
