# 0035 — Pack signatures, trusted keys, and the development key

Date: 2026-12-25. Work package: WP07.

- **What is signed** is the canonical JSON of a purpose, the pack's id and version, and the SHA-256 digest of every file but `signature.json`: hooks, tests, evaluation sets and the README included. A changed, added or missing file is named in the error.
- The files are read once into memory, verified, and parsed from the same memory. Apart from `signature.json`, nothing is parsed before the signature holds.
- **Line endings:** a carriage return before a line feed is left out before hashing, so checkouts on Windows and Linux are the same pack. Everything else counts.
- **Algorithms** come from the kernel's registry: a composite signature, by default `ed25519`, which must be there, and `ml-dsa-65`, which may be. **Every signature on the pack that the runtime can check must be valid and by a trusted key.** So for a pack signed with both, an operator trusts both public keys; with only the `ed25519` key the pack is refused with `signature_invalid`. Only where the runtime has no `ml-dsa-65` does the pack load by `ed25519` alone, and a notice says so. An operator can require both. This is post-quantum-ready in that sense and no other.
- **Trusted keys are the operator's** (`PACKS_TRUSTED_KEYS`, a file of public keys). A key inside a pack is never looked at. Several keys may be trusted, so a new one can be added before the old one goes.
- **The development key** is in `tools/pack-development-key.json`, both halves, so the packs of this repository can be signed and tested on any machine. It is public, so it proves nothing about who signed.
- **The loader refuses the development key by default**, by its content and not by its name. `developmentKeys: 'accept'` is a decision of the composition root, which must not offer it in production. With no trusted key nothing loads.

Consequence: a deployment must sign the packs with its own key (`npm run packs:sign -- --key …`) before they load in production. ML-DSA signatures differ each time, so the tool leaves a pack alone whose signature still holds.
