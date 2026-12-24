# 0015 — Tenant resolution and API keys

Date: 2026-12-24. Work package: WP04.

## Which tenant a request is for

There are three ways to tell, and **exactly one is used, chosen by what the request carries**:

| The request carries | The tenant is | If that fails |
|---|---|---|
| an API key | the tenant named in the key, once the key has been checked against that tenant's records | `unauthenticated` |
| a bearer token | the tenant whose issuer signed it; for an issuer of the platform itself, the tenant its `tenantClaim` names | `unauthenticated`; `tenant_missing` if a platform token names none |
| no credential | the tenant its host name is bound to | `tenant_missing` |

- **No fall-through.** A credential that is not accepted ends resolution. The host is not consulted, another kind of credential is not tried, and there is no default tenant anywhere in the code. The test presents thirteen kinds of invalid credential at a host that alone would have resolved, and checks that the host was never even looked up.
- **Disagreement is refused.** When a credential is valid and the request's host is bound to a *different* tenant, the request is refused with `tenant_scope_violation`. A host bound to nobody (a shared API address) says nothing and does not matter. A tenant's own issuer speaks for that tenant only: a token of it that names another tenant in its `tenantClaim` is refused.
- **The issuer is read from the token before verification**, to find the configuration to verify against, and is used for nothing else. The mapping issuer → tenant is the store's directory (kind `oidc-issuer`, key: SHA-256 of the issuer text), so an issuer belongs to at most one tenant. A shared identity provider that serves several tenants under one issuer name must be a platform issuer with a tenant claim.
- **Unknown host:** `tenant_missing`. A host is read strictly (lowercase, port and final dot removed, plain DNS labels only); anything else is an unknown host.
- **Tenant status.** Only `active` tenants resolve. A valid credential for a tenant that is not active is `forbidden` (the caller proved who they are; they are told the tenant is out of service). A host of such a tenant is `tenant_missing`, the same as an unknown host: someone without a credential learns nothing.
- **What a caller sees.** Every refused credential is `unauthenticated` with the same public message. Which check refused (`details.reason`) goes to the audit record only; `details` never leaves the process (kernel rule).
- **Records.** Every refusal is appended to the ledger as `identity.tenant.refused`: to the tenant's ledger when a tenant that exists was named, otherwise to the platform's through `appendPlatform`. The credential is never in the record. The refusal stands whether or not the record could be written: nothing was granted. Trust needs a platform event log for `appendPlatform` (decision 0010); until the server wires one in WP09, refusals with no tenant reach only the caller.
- **Where it runs.** `resolveTenant` and every directory or registry call run outside any tenant's flow, bound with `bindTenantContext` when `createIdentity` is called. Call `createIdentity` in the composition root, outside `withTenant`.
- `resolveTenant` verifies the credential fully, and `authenticate` verifies it again inside the tenant. That is one hash or one signature check twice per request; a shared result would be a cache of accepted credentials, which was not worth having.

## API keys

- **Form:** `amk1.<tenant id>.<key id>.<secret>`. The key id is 12 random bytes and the secret **32 random bytes** from the kernel registry, both base64url. The tenant id and key id say where to look, so finding a key is one read in that tenant's key-value space (`identity.api-keys`) and needs no global index of key hashes.
- **Stored:** a SHA-256 digest of `canonicalJson(["ameen.api-key.v1", tenant, key id, secret])`, never the key. The key text is returned once, as a `SecretValue`, by `issue` and `rotate` and exists nowhere else. Binding the tenant and key id into the hash means a stored hash copied to another tenant or record opens nothing.
- **Why not a password hash (scrypt, Argon2):** those exist to make guessing a low-entropy secret slow. This secret has 256 bits of entropy; guessing it is not possible at any hash speed, and a slow hash on every API request would be a way to exhaust the server. A leaked hash is still not a key. For a deployment that wants a stolen database copy to be useless even for checking a guess, `apiKeyPeppers` turns the digest into an HMAC under a server-side key; the stored value names the pepper's key id, so peppers can be rotated.
- **Comparison:** `cryptoRegistry.constantTimeEqual` over the digest bytes. **Every presented key costs the same work**: one registry read (when the text is a key at all), one key-value read, one hash, one constant-time comparison, whether the tenant exists, the key exists, the secret is wrong or the key is revoked. When there is no record the comparison runs against zeros. A test counts these calls for each case.
- **Revocation** is immediate and permanent (`status: revoked`), written with compare-and-set. **Expiry** is optional, in whole days. **Rotation** issues a new key with the old key's name, roles and scopes, and stops the old one at once or after `overlapHours` (at most 720).
- **Last used** is kept in a separate space (`identity.api-key-use`), written at most every five minutes per key, and never fails the request: it is information for the owner, not a condition.
- **Record first.** Issuing, revoking and every other change in this package writes its ledger entry before the change (`identity.api_key.issued` and so on). If the entry cannot be written, nothing changes. If the change then fails, a `…_failed` entry follows.
- A key authenticates as a `service` principal `api-key:<key id>` with the tenant roles and scopes it was issued with. A key cannot carry a platform role.

## Known limits

- Failed authentications are recorded one by one. Until rate limiting exists (WP09), someone can fill a tenant's ledger with refusals by sending bad keys or tokens that name that tenant.
- `authenticate` does not read the tenant's status again; `resolveTenant` did. A caller that skips `resolveTenant` must check it.
- Timing is equalised for the work this package does, not for the store beneath it.
