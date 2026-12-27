# 0099 — The key of a release

Date: 2026-12-28. Work package: WP14, part A.

**Context.** The packs of this repository are signed with a development key whose private half is public (decision [0035](0035-pack-signatures-and-keys.md)). Production refuses it. A release needs a key of its own.

**Decision.**

1. The owner makes the key once, on a machine of his: `npm run make:pack-key -- --public <file> > <file outside the repository>`. It has two halves in two algorithms, `ed25519` and `ml-dsa-65`. The private half goes into the secret store of whoever makes releases, and the file is deleted.
2. The build of the image gets it as a secret of the build (`PACKS=release`, `--secret id=pack_key`). It is there for one step, after everything was copied, and is in no layer. `sign-packs --release` refuses to sign without a key of its own, with half of one, and with the development key.
3. The public half is published with the release, beside the image and not only in it. The operator names the file in `PACKS_TRUSTED_KEYS`.

**Why the image does not bring the public key along.** A key that comes with what it signed shows that the two fit together, and not who made them. Whoever could change the image could change the key in it.

**How production refuses the development key** was there before and is now held from end to end: with only the release key trusted, packs with the development signature are refused (`signature_invalid`); a file of trusted keys that names the development key is refused by itself, whatever name it is given there. An image built without `PACKS=release` therefore does not start in production.

**A new key.** Put its public half into the file of trusted keys beside the old one, on every node, then bring the release that is signed with it, then take the old one out.

**A lost key** is replaced in the same way. **A key somebody else may have** is taken out of the file of trusted keys first: the packs it signed are then refused at the next start, so have a release with the new key ready.
