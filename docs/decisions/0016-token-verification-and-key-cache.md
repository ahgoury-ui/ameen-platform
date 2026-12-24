# 0016 — Token verification and the cache of issuers' keys

Date: 2026-12-24. Work package: WP04.

A token is a JWS in compact form (RFC 7515, 7519). Everything it is checked against comes from the issuer configuration an administrator wrote; **nothing in a token chooses how it is checked.**

## Order of checks

1. **Shape.** At most 8192 characters; exactly three segments (an encrypted token has five and is refused); each unpadded base64url in its one canonical spelling; **an empty signature is refused** (`token_unsigned`). Header and payload must be JSON objects, parsed by a strict parser written for this: a member name given twice is refused at any depth (JSON.parse would silently keep the last, and two parsers that disagree on which one counts is an attack), nesting and number of values are bounded (header 3 levels / 32 values, payload 8 / 512), and objects have no prototype.
2. **Algorithm.** `alg` must be a text and must be in the issuer's `algorithms`. That list can only hold `RS256`, `PS256`, `ES256`, `EdDSA`: `checkIssuerConfig` refuses anything else, so **`none` and every HMAC name cannot be configured at all**, in any spelling. This is decided before any key is looked at.
3. **Header.** `crit` present: refused (no extension is understood). `jwk`, `jku`, `x5u`, `x5c` present: refused; a token never brings or points to its own key. `typ`, when present, must be `JWT` or `at+jwt` (with or without `application/`). **`kid` is required.**
4. **Key.** Only keys of *this issuer's* key set with *this* `kid` are tried (at most four that share it). The kernel's `importPublicJwk(jwk, alg)` refuses a key whose type, curve, size or declared `alg`/`use` does not fit the algorithm, so an RSA key is never used for an EC or EdDSA token, nor a key published for PS256 for RS256. Verification passes an allow-list of exactly the one algorithm to the registry.
5. **Claims**, only after the signature: `iss` equal to the configured issuer, exactly; `aud` a text or a list of texts, one of which is configured; `azp`, when present and `authorizedParties` is set, one of them; `exp` and `iat` required and numbers; `nbf` optional; `sub` required, a text of 1 to 256 characters.

Times: skew `clockSkewSeconds`, default 60, at most 300. Expired when `now >= exp + skew`. Not yet valid when `now + skew < nbf`. Issued in the future when `now + skew < iat`. Too old when `now - iat > maxTokenAgeSeconds + skew` (default 24 hours), whatever `exp` says. The clock is injected.

## The two attacks named in the work package

- **`none`.** Refused three times over, each alone sufficient and each tested alone: the empty signature, the allow-list (which cannot contain `none`), and the kernel's `fromJoseAlgorithm`, which knows no such algorithm. The tests send eight spellings with no signature, a real signature and a junk one.
- **Algorithm confusion.** An HS256 token whose HMAC key is the issuer's public key (as PEM in two forms, DER, the JWK text, the modulus), is refused by the allow-list before any key is touched; there is also no code path that would use a public key as an HMAC key, because identity has no HMAC verification of tokens and the kernel's key objects are typed by algorithm. Cross-type confusion among asymmetric algorithms (an RS256 header over an ES256 signature by a published EC key, and the reverse; an EdDSA token naming the RSA key) is refused at key import (`key_unusable`).

Fixtures: the kernel generates no RSA or EC keys and tests outside the kernel may not use `node:crypto`, so the RS256/PS256/ES256 and HMAC-confusion tokens in `packages/identity/tests/fixtures/tokens.ts` were generated once, outside the repository, with throwaway keys whose private halves were discarded. Tokens for the claims tables are signed in the tests with an Ed25519 key from the registry.

## Keys of an issuer

An issuer has `jwks` (the keys inline; no network) or `jwksUri` (`https` only, no credentials in the address).

- **Fetching** goes through an injected `KeySetFetcher`. `createFetchKeySetFetcher` builds one on `fetch`: `GET`, `redirect: 'error'`, no credentials, 5 s limit, status 200 only, body read up to 64 KiB. Tests use fakes; nothing in the tests opens a connection. Without a fetcher, an issuer with `jwksUri` has no keys and its tokens are refused. The fetcher does not check the host against private address ranges; the composition root wraps it with the outbound guard (WP06/WP09).
- **Cache.** A key set is used for 1 hour (`freshMs`). A `kid` that is not in the cached set triggers a refresh, so a rotated key works without waiting, **but one address is fetched at most once per minute (`minRefreshMs`), counting failed attempts**: tokens with invented key ids cannot make the platform call the issuer more often. Requests that need a fetch and arrive together share one. At most 256 addresses are remembered, 64 keys per set.
- **Failure.** If the issuer cannot be reached or answers with something that is not a key set, the keys already held stay in use for up to 24 hours from their last successful fetch (`maxStaleMs`); after that, or with none, verification rejects with `unavailable`. So an outage at the issuer does not lock out everyone at once, and a removed key is trusted for at most a day past the outage's start. An issuer that must revoke a key faster needs the administrator to change the configuration.
- The fetch runs outside any tenant's flow (bound at construction): a key set serves every request of that issuer.

## Changes after review round 1

- **A key that is cached and fresh is served at once.** Before, every request for an issuer waited for a refresh that was under way, also when the key it wanted was there: a sender with no valid token could name an unknown key id once a minute and hold every valid sign-in of that issuer for as long as the issuer took to answer. Now only a request whose key is missing, or whose set is older than `freshMs`, waits.
- **Every wait is bounded with injected time.** One fetch may take `fetchTimeoutMs` (default 10 s) whatever the fetcher does; the limit is a timer passed in as `wait` (tests pass their own; the default is a timer of the runtime that does not keep the process alive). A fetcher without a limit of its own therefore cannot hold requests for ever. When the time is up, keys held before stay in use as after any failed fetch; with none, the answer is `unavailable`.
- A subject `anonymous` in a token is refused, and the principal of a token accepted after its `exp` within the tolerated clock difference expires at `exp`: see decision 0017.
