# 0015 — Tenant resolution and API keys

Date: 2026-12-24. Work package: WP04.

> Since WP10: tenants bind their own host names with a DNS record, and one issuer per kind holds for changes at the same moment. See decision 0058.

## Which tenant a request is for

There are three ways to tell, and **exactly one is used, chosen by what the request carries**:

| The request carries | The tenant is | If that fails |
|---|---|---|
| an API key | the tenant named in the key, once the key has been checked against that tenant's records | `unauthenticated` |
| a bearer token | the tenant whose issuer signed it; for an issuer of the platform itself, the tenant its `tenantClaim` names | `unauthenticated`; `tenant_missing` if a platform token names none (and `authenticate` refuses such a token in every tenant, decision 0017) |
| no credential | the tenant its host name is bound to | `tenant_missing` |

- **No fall-through.** A credential that is not accepted ends resolution. The host is not consulted, another kind of credential is not tried, and there is no default tenant anywhere in the code. The test presents thirteen kinds of invalid credential at a host that alone would have resolved, and checks that the host was never even looked up.
- **Disagreement is refused.** When a credential is valid and the request's host is bound to a *different* tenant, the request is refused with `tenant_scope_violation`. A host bound to nobody (a shared API address) says nothing and does not matter. A tenant's own issuer speaks for that tenant only: a token of it that names another tenant in its `tenantClaim` is refused.
- **The issuer is read from the token before verification**, to find the configuration to verify against, and is used for nothing else. The mapping issuer → tenant is the store's directory (kind `oidc-issuer`, key: SHA-256 of the issuer text), so an issuer belongs to at most one tenant. A shared identity provider that serves several tenants under one issuer name must be a platform issuer with a tenant claim.
- **Unknown host:** `tenant_missing`. A host is read strictly (lowercase, port and final dot removed, plain DNS labels only); anything else is an unknown host.
- **Tenant status.** Only `active` tenants resolve. A valid credential for a tenant that is not active is `forbidden` (the caller proved who they are; they are told the tenant is out of service). A host of such a tenant is `tenant_missing`, the same as an unknown host: someone without a credential learns nothing.
- **What a caller sees.** Every refused credential is `unauthenticated` with the same public message. Which check refused (`details.reason`) goes to the audit record only; `details` never leaves the process (kernel rule).
- **Records.** Every refusal is appended to the ledger as `identity.tenant.refused`: to the tenant's ledger when a tenant that exists was named, otherwise to the platform's through `appendPlatform`. The credential is never in the record. The refusal stands whether or not the record could be written: nothing was granted. **The record is written after the answer** (see "What a refusal costs in time"). Trust needs a platform event log for `appendPlatform` (decision 0010); until the server wires one in WP09, refusals with no tenant reach only the caller.
- **Where it runs.** `resolveTenant` and every directory or registry call run outside any tenant's flow, bound with `bindTenantContext` when `createIdentity` is called. Call `createIdentity` in the composition root, outside `withTenant`.
- `resolveTenant` verifies the credential fully, and `authenticate` verifies it again inside the tenant. That is one hash or one signature check twice per request; a shared result would be a cache of accepted credentials, which was not worth having.

## API keys

- **Form:** `amk1.<tenant id>.<key id>.<secret>`. The key id is 12 random bytes and the secret **32 random bytes** from the kernel registry, both base64url. The tenant id and key id say where to look, so finding a key is one read in that tenant's key-value space (`identity.api-keys`) and needs no global index of key hashes.
- **Stored:** a SHA-256 digest of `canonicalJson(["ameen.api-key.v1", tenant, key id, secret])`, never the key. The key text is returned once, as a `SecretValue`, by `issue` and `rotate` and exists nowhere else. Binding the tenant and key id into the hash means a stored hash copied to another tenant or record opens nothing.
- **Why not a password hash (scrypt, Argon2):** those exist to make guessing a low-entropy secret slow. This secret has 256 bits of entropy; guessing it is not possible at any hash speed, and a slow hash on every API request would be a way to exhaust the server. A leaked hash is still not a key. For a deployment that wants a stolen database copy to be useless even for checking a guess, `apiKeyPeppers` turns the digest into an HMAC under a server-side key; the stored value names the pepper's key id, so peppers can be rotated.
- **Comparison:** `cryptoRegistry.constantTimeEqual` over the digest bytes. **Every presented key costs this package the same work before the answer**: one registry read (when the text is a key at all), one key-value read, one hash, one constant-time comparison, whether the tenant exists, the key exists, the secret is wrong or the key is revoked. When there is no record the comparison runs against zeros. A test counts these calls for each case.
- **Revocation** is immediate and permanent (`status: revoked`), written with compare-and-set. **Expiry** is optional, in whole days. **Rotation** issues a new key with the old key's name, roles and scopes, and stops the old one at once or after `overlapHours` (at most 720); its rules are under "Rotation" below.
- **Last used** is kept in a separate space (`identity.api-key-use`), written at most every five minutes per key, and never fails the request: it is information for the owner, not a condition.
- **Record first.** Issuing, revoking and every other change in this package writes its ledger entry before the change (`identity.api_key.issued` and so on). If the entry cannot be written, nothing changes. If the change then fails, a `…_failed` entry follows.
- A key authenticates as a `service` principal `api-key:<key id>` with the tenant roles and scopes it was issued with. A key cannot carry a platform role.

## Known limits

- Failed authentications are recorded one by one. Until rate limiting exists (WP09), someone can fill a tenant's ledger with refusals by sending bad keys or tokens that name that tenant.
- `authenticate` does not read the tenant's status again; `resolveTenant` did. A caller that skips `resolveTenant` must check it.
- Timing is equalised for the work this package does before it answers, not for the store beneath it: a read of a key that exists and one that does not may differ in the database.

## Changes after review round 1

### Who may issue, and for whom a key answers

- Every administrative call takes the **principal** who makes it (`by`) and authorises it inside: `keys.manage` for `issue`, `revoke` and `rotate`. Before, the caller passed a name and was trusted to have checked.
- **A key is never worth more than whoever makes it.** The roles of the key must not carry a permission the issuer lacks at that moment, and its scopes must be ones the issuer holds or may grant (`scopes.grant`); otherwise `forbidden` (`grant_exceeds_own`), recorded. The same holds at rotation, for whoever rotates (decision 0017).
- **The person behind a key** is stored on it as `responsible`: the issuer when a person issues it, and the person behind the issuing credential when a key issues a key, through any number of steps. Whoever rotates a key becomes the person behind the new one: they are shown it. `authenticate` puts that person on the principal (`Principal.responsible`, kernel contract); nothing a caller sends can set it. Maker–checker and "nobody sets their own roles" compare this person (decisions 0017 and 0020).
- **When the issuer later loses a role, the key keeps what it was issued with**, until it is revoked or it expires. The roles a person holds come partly from their token, which is not there when their key is used, so the key cannot be re-bounded at each use. What is checked at each use: if the person behind the key has been **disabled** in the tenant (`roles.assign` with `status: disabled`), the key is refused (`issuer_disabled`). Taking a role from someone therefore means reviewing their keys; `apiKeys.list` shows `responsible` for that purpose.

### Rotation

- A key that is **revoked or has expired is not rotated** (`conflict`): it is over, and a new key is issued in the ordinary way. Before, rotating an expired key gave a working key.
- The replacement **lives as long as the old key was issued for** (`lifetimeDays`), or for `expiresInDays` when given. A key that had an end never gets a replacement without one; a key from before this rule that has an expiry but no recorded lifetime needs `expiresInDays` (`validation_failed` otherwise). Before, rotation dropped the expiry.
- An overlap shortens the old key's life to `overlapHours`, never extends it, and is recorded as `identity.api_key.expiry_set` before it is written.

### Host names and issuer names

Nothing in this package can tell who owns a DNS name or an issuer name, and the first tenant to enter one holds it. So:

- **Binding a host name is the platform operator's act**: `hosts.bind` needs `platform.tenants.manage`, which no tenant role holds. A tenant releases its own names itself (`tenant.manage`).
- **Reserved names.** `reservedHosts` (configuration, at `createIdentity`) lists the names the platform itself is served at; an entry beginning with a dot reserves every name under it. A reserved name is bound to nobody, by anybody (`conflict`).
- **An issuer is entered, and changed, by the platform operator** (`platform.tenants.manage` beside `identity.manage`). Round 1 let the tenant change its own issuer alone; round 2 took that away (decision 0017, "Issuer configuration").
- **Left for WP10:** proof of ownership (a DNS record for a host name; for an issuer, fetching its discovery document and a signed challenge), which would let a tenant bind its own names without the operator.
- **Release is checked against the directory.** `hosts.unbind` and `issuers.remove` remove the directory entry only when the directory says the name is this tenant's now; a note the tenant kept of a name that has since gone to another tenant is removed without touching that tenant's binding. *Residual:* the directory port's `unbind` takes no owner, so the check and the removal are two steps. Between them the name would have to be released and bound to another tenant, which only the platform operator can do. A conditional `unbind` in the store port closes it and belongs with the next change to that port; the store was not changed in this work package.
- **One issuer per kind of subject** is now kept by a place per kind (`identity.issuer-slots`) that is written only if absent, so two issuers added at the same moment cannot both take it.

### What a refusal costs in time

The earlier text said every presented key costs the same work. That held for this package's reads and its one hash, and not for the request: the refusal's record was written before the answer, into the tenant's ledger when the tenant exists and into the platform's log (which fails at once until WP09) when it does not. Measured in review on SQLite: 11.5 ms against 0.7 ms, which tells which tenants exist.

Now the record of a refused, unauthenticated request is **written after the answer**, for both paths alike. Record-then-act is the rule for acts; a refusal grants nothing, so nothing waits for its record. They are handed to a bounded line and written in the background; how that line behaves, and what can be lost from it, is under "Changes after review round 2". What holds now: **the work this package does before answering is the same for a tenant that exists and one that does not.** What is not claimed: equal time in the store beneath, or under load. Issuers are treated the same way.

## Changes after review round 2

### The line of refusal records

- **Time.** A record carries the time of the refusal (`occurredAt` is taken when the request is refused), not the time it was written.
- **One at a time.** The line is written by one writer, one record after the other. Measured in review: 200 refusal records took 59 s on this disk with durable writes, and the tenant's own acts waited behind them, because all 200 were at the ledger at once. Now a tenant's act finds at most one refusal record in front of it at the ledger.
- **Bounded.** 1024 records may wait. More are dropped, and **the ledger is told** (when exactly: "Changes after review round 3"): one `identity.records.dropped` entry per tenant concerned (the platform's log for refusals that named no tenant) gives the number and the period. Before, 1100 simultaneous refusals left 1024 records and a count in memory only.
- **Failures are counted.** A write that fails is counted (`identity.failedRecords()`), and so is a write that does not end within 30 s, which is then given up so that the line moves on. `identity.droppedRecords()` counts the dropped ones. Both are for the server's metrics (WP09).
- **`settled(limitMs)`** resolves `true` when everything handed over was written or given up, and `false` after the limit (default 60 s). All waits here go through an injected timer (`wait`).
- **Decided, and left for WP09:** records are neither batched nor sampled here. With one writer and a bounded line, a flood of refusals costs a tenant one record's write time per act and, at most, a summary instead of the single records. Limiting refusals per source, so that the line does not fill in the first place, is rate limiting and belongs to WP09; sampling per source belongs with it.

### A key made with a key

- **It never outlives the key it was made with.** A key issued by a key principal ends no later than the issuing key: with no `expiresInDays`, or a longer one, it takes the issuing key's end. Before, a two-day key that held `keys.manage` could issue a key with no end.
- **Revoking a key revokes every working key that was issued with it**, and with those, through every step (`identity.api_key.revoked` for each). A key is revoked because it may be in the wrong hands, and whoever held it could have made others. Keys the same person issued in person are not touched. Rotation does not do this: the keys a rotated key issued stay, bounded by the end the rotated key had.

### An issuer's place

The place a tenant has per kind of subject (`identity.issuer-slots`) was taken before the directory was asked, and stayed taken when the directory refused (an issuer another tenant holds): the tenant then had no issuer, nothing to remove, and no issuer of that kind could ever be added. Now the place is given back when the addition fails; a place that names an issuer the tenant does not have (left by a process that stopped half way) is taken over by the next addition; and `issuers.remove` of a name gives back any place that names it, also when there is no issuer to remove.

## Changes after review round 3

### An issuer changed by two at once

In review, someone with `identity.manage` alone kept putting the configuration an issuer had; the operator replaced that configuration (a leaked signing key, a role map that gave too much); the identical put, decided from a read made before the operator's change, was written after it and brought the old keys and role map back. The same brought back an issuer the operator had just removed.

- **Putting the configuration an issuer already has writes nothing** and leaves no ledger entry: nothing changed, so nothing claims a change.
- **Every write of an issuer is made against the version that was read**: a change over the configuration it looked at, an addition only where there is none, a removal of the configuration it looked at. Whoever comes second gets `conflict` and looks again. So two operators cannot overwrite each other either, and a removal does not take away a change it has not seen.
- **One issuer per kind, again.** The round-2 rule that a place naming an issuer the tenant does not have is taken over let a second addition take the place of a first that had its place but had not yet written its issuer. Now an addition checks, after it has written, that the place still names it, and otherwise takes back what it wrote (`conflict`). *Residual:* the directory binding of the name that gave way stays, bound to the same tenant, without an issuer; it harms nothing and is used again when that issuer is entered.
- **A change of kind that fails gives back the place of the new kind.** Before, only a failed addition did.
- The note a tenant keeps of a host name is likewise removed only as it was read (`hosts.unbind`).

### Keys

- **A key issued while its issuing key is being revoked does not survive.** A request authenticated before the revocation could write its new key after the revocation had looked for issued keys. Now the issuing key is read again after the new key is written; if it is no longer active, the new key is revoked (`identity.api_key.revoked`, reason `issuing_key_ended`, by the system) and the call ends in `conflict`.
- **For a key that may be in the wrong hands: revoke, do not rotate.** Rotation replaces a key and leaves the keys it issued working until the end the rotated key had; revocation ends them all. Rotation is for the ordinary change of a key that is not suspected.
- **Disabling a service stops the keys it issued.** A key issued by a service nobody answers for has no `responsible`; at each use the issuer on the record (`createdBy`) is now looked up as well, and the key is refused (`issuer_disabled`) when that service or member of staff is disabled. *Left for WP10, with key administration:* a key issued by such a key names the key as its issuer, not the service, so it is not stopped this way; revoking the service's key ends it.

### The line of refusal records, corrected

- **When the summary is written.** The round-2 text said "as soon as the line has room"; the code waited until the line was empty, so under a flood that did not stop (2001 records dropped in review) no summary was written until it did. Now a summary that is due is written **at once, before the next record, then again after every 16 records while records are still being dropped, and when the line is empty.**
- **A summary that cannot be written keeps its count**, and the count goes into the next one, with the earlier start of the period. The writer goes on with the records meanwhile.
- **Known, for WP09: one line serves every tenant.** A tenant whose ledger does not answer holds the line for 30 s per record of that tenant before the write is given up. With 1023 such records in front, a refusal record of another tenant waits 8.5 hours, and new ones are dropped (and summarised) meanwhile. What is delayed is the *record* of refusals; the refusals themselves and every tenant's own acts are not, since nothing waits for this line. A line or a limit per tenant belongs with rate limiting and metrics in WP09.
