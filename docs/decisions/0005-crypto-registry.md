# 0005 — Crypto registry

Date: 2026-12-23, revised 2026-12-24 after review. Work package: WP01.

## Stored form

Every output is a plain JSON object that names its algorithm, and its key where one is involved: `{ alg, value }`, `{ alg, kid, value }`, `{ alg, kid, nonce, ciphertext, tag }`, `{ alg, kid, ciphertext }`. Binary fields are unpadded base64url, accepted only in canonical spelling so equal bytes have equal text. Fields may be added as optional; none is renamed or removed. `tests/fixtures/stored-values.ts` holds values written by the first build; they must verify for ever.

Checks read the algorithm from the value and proceed in a fixed order: shape (`validation_failed`), known identifier (`algorithm_unsupported`), caller's allow-list (`algorithm_not_allowed`), available in this runtime (`algorithm_unsupported`), key found by id and algorithm (`algorithm_mismatch` when the id exists only under another algorithm), then the operation (`signature_invalid` or `integrity_failed`). Checks return nothing and throw on failure, so a result cannot be ignored.

Rotation: a new algorithm is a new row in `crypto/algorithms.ts` with a new identifier. Old values keep their identifier and verify as before. To stop accepting an algorithm, callers pass `allow`; the row stays so that history remains verifiable.

## Algorithms

| Kind | Identifiers |
|---|---|
| Hash | `sha-256`, `sha-512`, `sha3-256`, `sha3-512` |
| MAC | `hmac-sha-256`, `hmac-sha-512` |
| KDF | `hkdf-sha-256`, `hkdf-sha-512` |
| Signature | `ed25519`, `ml-dsa-65` |
| Verification only | `rsa-pkcs1-sha-256`, `rsa-pss-sha-256`, `ecdsa-p256-sha-256` |
| AEAD | `aes-256-gcm`, `chacha20-poly1305` |
| KEM | `ml-kem-768` |

SHA-3 is included as a hash from a different family. ChaCha20-Poly1305 is included as an AEAD that does not depend on AES.

## Verifying tokens from identity providers

OIDC tokens (WP04) are signed with RS256, PS256, ES256 or EdDSA. The first three are registered as verification-only algorithms: the registry has no key generation, no signing and no private-key import for them, in the types and at run time. The JOSE names exist in one place, `crypto/jose.ts`: `fromJoseAlgorithm` maps a header's `alg` to a registry id and refuses everything else (`none`, the HMAC family, other sizes), and `importPublicJwk(jwk, joseAlg)` imports a published key for one algorithm.

A JWK is refused when its type or curve does not fit the algorithm, when its own `alg` names another algorithm, when `use` is not `sig` or `key_ops` lacks `verify`, when it contains private or symmetric members, when it has more than 32 members or a malformed `key_ops`, or when a member is not canonical base64url or is longer than its limit. Only the checked public members are handed to the runtime's parser. A key is imported for exactly one algorithm, so an RSA key imported for PS256 does not verify an RS256 signature.

Fixed parameters: PS256 uses MGF1 with SHA-256 and a salt as long as the digest, and no other salt length verifies; an ES256 value is the 64-byte `r||s` of RFC 7518, never DER. Tests use the vectors of RFC 7515 appendices A.2 and A.3 and RFC 8037 appendix A.4; no published vector was available for PS256, so its fixture was generated once and its private key discarded.

### Keys chosen by the other side

Whoever publishes a key chooses every byte of it, so two things hold for every public key, in whichever form it arrives (JWK or stored SPKI): the checks are the same, made in one place (`assertKeyFits`) on the parsed key, and no input is processed before its length has been bounded.

- **RSA**: modulus of 2048 to 8192 bits; exponent odd, at least 65537 and below 2^32. With exponent 1 the padded digest is its own signature, so anyone can forge; a small exponent invites forgery against lax padding checks; a very large modulus or exponent makes each verification slow, at the publisher's choosing. The upper limits are a choice: no provider known to us exceeds them, and a tenant that meets one will see `validation_failed` at import, not a slow service.
- **Ed25519**: a point of small order is refused (the eight such points, in every encoding the runtime accepts). With such a key, a fixed signature verifies for messages nobody signed; the runtime does not check this itself.
- **ECDSA P-256**: the runtime checks that the point is on the curve; the registry checks the curve.
- **Sizes**: a JWK's `n` is limited to the text length of 8192 bits (plus one leading zero byte, which some publishers add), `e` to 8 characters, coordinates to 43; every binary field of a stored value to 16 384 characters, a digest or MAC tag to 128, a nonce or tag to 32, an algorithm name to 64. The limit is checked before the text is examined, so refusing an oversized input costs the same whatever its size. Encrypted data has no limit of its own: it is as long as what the caller encrypted. A signature whose length is not the one its algorithm and key produce is `signature_invalid` without reaching the runtime.

### Key ids

Identity providers choose their key ids freely (RFC 7517 allows any text), so a public key, and a signature naming one, may carry any id of 1 to 256 characters that has no control characters and is well-formed Unicode: `1234example=`, `abc/def+ghi=`, ids with spaces or non-Latin letters. This cannot make a stored value ambiguous, because an id is never placed in a delimited text form: stored values and exported keys carry it as a JSON string, the AEAD binding uses a length-prefixed list, and the composite header and the `alg:value` digest text contain no id. Ids are compared exactly, with no trimming, case folding or Unicode normalisation; ill-formed Unicode is refused because two different ill-formed ids could encode to the same bytes. Internal error messages do not quote ids.

The platform's own keys (secret keys and key pairs, and therefore MAC tags, ciphertexts and encapsulations) keep the plain rule: 1 to 128 of `A-Z a-z 0-9 . _ : -`. An absent id means "derive one"; `null` or any non-text id is refused.

To verify a token, the caller builds `{ alg: fromJoseAlgorithm(header.alg), kid: header.kid, value: signature }` and calls `verify` with its own `allow` list.

## Post-quantum: detected, not assumed

Each algorithm is probed once per process with a real operation (generate, sign and verify; encapsulate and decapsulate), not by checking that a function exists. `capabilities()` returns the result with one notice per unavailable algorithm; nothing is printed. An unavailable algorithm fails closed with `algorithm_unsupported`. `encapsulate` and `decapsulate` are looked up on the module at run time, because a named import of a missing export would stop the kernel from loading on an older runtime.

On Node 24.11.0 with OpenSSL 3.5.4, ML-DSA-65 and ML-KEM-768 both work (signature 3309 bytes; ciphertext 1088 bytes, shared secret 32 bytes).

`createCryptoRegistry({ disabled })` treats the listed algorithms as missing. It lets the tests exercise the degraded path on a runtime that has everything, and lets a deployment refuse an algorithm outright.

The tests do not ask the registry whether the runtime has the post-quantum algorithms. They decide it from the runtime's versions (OpenSSL 3.5 and Node 24.7 or later must have both) and fail if the registry disagrees, so a defect that makes an algorithm look unavailable cannot hide in the degraded branch.

## No classical KEM

There is no X25519-based KEM. Doing it soundly means implementing DHKEM from RFC 9180 and checking it against that document's vectors, and no work package through WP16 needs public-key encryption inside the platform: envelope encryption wraps tenant keys with a symmetric key or the customer's key service, and the hybrid key exchange of section 5 happens in TLS at the edge. Without ML-KEM the registry has no KEM and says so.

## Composite signatures

A ledger checkpoint is signed with Ed25519 and, where available, ML-DSA-65. `signComposite` makes one component per algorithm. Each component signs `"ameen.composite-v1\n" + sorted algorithm list + "\n" + message`, so removing a component invalidates the others, even for a verifier that would have accepted one algorithm alone.

Plain `sign` and `verify` refuse any message that starts with `ameen.composite-`. Without that, a party who could get plain text of their choosing signed could ask for a signature over a header and message, and present it as a composite component. With it, a component is never a valid plain signature and a plain signature is never a valid component, for this format and later ones. The prefix cannot collide with a token's signing input, which starts with base64url text, and the RFC 8032 vector is unaffected. The limit of the property: it holds for keys used through the registry; a private key exported and used elsewhere is outside it.

`verifyComposite` takes `require`, the algorithms that must be present and valid. Every other component the runtime can check must also be valid. A component whose algorithm the runtime lacks fails the call if it was required and is listed as `unverified` if it was not. This is our own construction, not the IETF composite-signature draft; the format identifier leaves room to add that later.

## AEAD

The nonce is 96 random bits generated inside `encrypt`; callers cannot supply one. With random nonces one key should stay well under 2^32 messages, which a key per tenant and purpose with rotation (WP16) satisfies. The authenticated data is a length-prefixed list of the format label, the algorithm, the key id and the caller's associated data, so relabelling a stored value fails decryption. Tags are 16 bytes; shorter ones are refused.

## Key derivation

`deriveBytes` is HKDF exactly as RFC 5869 defines it, for interoperating with something that fixes the inputs. `deriveKey` is what the platform uses for its own keys: it requires a non-empty purpose in `info` and derives with `info' = length-prefixed("ameen.kdf.v1", target algorithm, purpose)`, so one input never yields the same bytes for two algorithms or two purposes.

## Keys

A key object belongs to one algorithm and has an id. Among several keys, the one used is the one with the value's id and algorithm: ids are unique per algorithm, so a classical and a post-quantum key of one signer may share an id. The material is in a private field and does not appear in JSON or inspection. The type parameter keeps signature, KEM, encryption, MAC and derivation keys apart at compile time, and each operation checks again at run time. A KEM shared secret is typed as KDF input only. Key pairs are stored as SPKI and PKCS #8 in base64url; an imported key whose real type, curve or size differs from its label is refused, as is one that would make forgery easy (see "Keys chosen by the other side"). Without a caller-chosen id, a key pair's id is the first 16 bytes of the SHA-256 of its public key.

ML-KEM rejects implicitly: a well-formed but altered ciphertext yields an unrelated secret instead of an error. `decapsulate` documents this; what was protected with the real secret then fails to decrypt.

## Limits

- Operations are synchronous and keys are held in process memory. A signer backed by a key service or hardware (WP16, WP23) will need an asynchronous port.
- `constantTimeEqual` does not hide the lengths of its inputs.
- The registry is frozen, but it runs in the same process as its callers: it prevents mistakes, not hostile code.
