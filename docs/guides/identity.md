# Identity

`@ameen/identity` answers three questions: which tenant a request is for, who is calling, and what they may do. It implements the kernel's `IdentityPort` and the administration around it. It depends on `@ameen/kernel` only: storage, the tenant directory and the audit ledger reach it as kernel ports. Reasons for the choices: [0015](../decisions/0015-tenant-resolution-and-api-keys.md), [0016](../decisions/0016-token-verification-and-key-cache.md), [0017](../decisions/0017-roles-agents-and-token-exchange.md).

## Wiring (in `server` only)

```ts
const identity = createIdentity({
  storage: store.storage,          // tenant data: key-value
  platform: store.platform,        // tenant registry and directory
  ledger: trust.ledger,            // every change and every refusal is recorded here
  clock, crypto: cryptoRegistry,
  keySetFetcher: createFetchKeySetFetcher(),   // omit: issuers with jwksUri have no keys
  platformIssuers: [...],          // the operator's own staff
  apiKeyPeppers: [...],            // optional
  exchangers: { main: adapter },   // optional: token exchange adapters by name
  reservedHosts: ['api.platform.example', '.internal.example'],   // names no tenant can be bound to
});
```

Call it outside any tenant's flow. `identity.resolveTenant`, `authenticate`, `authorize` and `exchangeCustomerToken` are the kernel port; `apiKeys`, `issuers`, `hosts`, `roles`, `agents`, `exchanges` and `access` are administration, each taking a tenant scope and the `Principal` who acts (`by`). Each checks that principal's permission itself and records a refusal: `keys.manage`, `roles.manage`, `identity.manage`, `actions.manage` (agents), `tenant.manage` (anonymous access, releasing a host), and `platform.tenants.manage` (binding a host, entering a new issuer name).

Records of refused, unauthenticated requests are written after the answer, one at a time, with the time of the refusal. `await identity.settled(limitMs)` at shutdown waits for them and says whether all were written. Each tenant has its own line, at most 32 of them, and tenants beyond that share one; more than 256 waiting in a line are dropped. The ledger then gets an `identity.records.dropped` entry with their number and period, at once and then after every 16 records while more are being dropped. A tenant whose ledger does not answer delays its own records only (decision 0051). `identity.droppedRecords()` and `identity.failedRecords()` are for metrics.

## A request, step by step

```ts
const tenantId = await identity.resolveTenant({ credential, host });   // throws, or names one tenant
// load the tenant, then inside withTenant(tenant, …):
const principal = await identity.authenticate(scope, credential);
await identity.authorize(scope, principal, 'config.propose');          // or 'action:orders.cancel'
```

| Credential | Tenant | Principal |
|---|---|---|
| `{ kind: 'api_key', key }` | the tenant in the key | `service`, id `api-key:<key id>`, the key's roles and scopes, and `responsible`: the person who issued it |
| `{ kind: 'bearer', token }` | the tenant of the token's issuer, or the tenant a platform issuer's claim names (a platform token that names no tenant is refused everywhere) | what the issuer signs in: `staff`, `customer`, `external_agent` or `service` |
| `{ kind: 'none' }` | the tenant the host is bound to | refused, unless the tenant set `access.anonymousCustomers`; then an anonymous customer |

An invalid credential is `unauthenticated` and nothing else is tried. No credential and no bound host is `tenant_missing`. A valid credential at another tenant's host is `tenant_scope_violation`. A tenant that is not `active` does not resolve. All refusals look alike to the caller; the reason is in the ledger entry (`identity.tenant.refused`, `identity.authentication.refused`, `identity.access.denied`). `authenticate(scope, credential, { unrecorded: true })` refuses in the same way without an entry; it is for a caller that limits failures and has already recorded that the limit was reached, as the server does.

## API keys

```ts
const { key, info } = await identity.apiKeys.issue(scope, { name: 'website', roles: ['service'], scopes: ['action:orders.*'], expiresInDays: 90, by: admin });
key.reveal();   // amk1.<tenant>.<key id>.<secret>: shown now, stored nowhere
await identity.apiKeys.rotate(scope, info.id, { by: admin, overlapHours: 24 });
await identity.apiKeys.revoke(scope, info.id, admin);
```

A key never holds a permission its issuer lacks at that moment, nor a scope the issuer neither holds nor may grant (`scopes.grant`): `forbidden` otherwise. The issuer is the person behind the key (`responsible`); a key issued by a key answers to the person behind the first. If that person is later disabled in the tenant, the key stops; if they only lose a role, the key keeps what it was issued with until it is revoked, so review their keys. A key issued by a service stops when that service is disabled.

Rotation needs a key that still works: a revoked or expired key is not rotated. The new key lives as long as the old one was issued for (or `expiresInDays`), never without an end when the old one had one. An overlap can shorten the old key's life, not extend it, and is recorded (`identity.api_key.expiry_set`).

A key issued with a key ends no later than that key, and revoking a key revokes every key that was issued with it, one that was being issued at that moment included. **For a key that may be in the wrong hands, revoke; do not rotate**: rotation leaves the keys it issued working. The `security` role issues ordinary `service` keys; a key with more than that is issued by someone who holds more.

Only a digest is stored. `list` and `get` return name, roles, scopes, status, expiry and `lastUsedAt` (written at most every five minutes), never the hash.

## Token issuers

```ts
await identity.issuers.put(scope, {
  issuer: 'https://id.demo-bank.example',
  audiences: ['ameen'],
  algorithms: ['RS256'],                 // RS256, PS256, ES256, EdDSA; nothing else can be listed
  jwksUri: 'https://id.demo-bank.example/keys',   // or jwks: { keys: [...] }
  subjectKind: 'staff',                  // staff | customer | external_agent | service; one issuer per kind
  roleClaim: 'groups', roleMap: { 'risk-team': 'risk' },
  labelClaim: 'groups', labelMap: { 'gold-tier': 'members' },   // which documents they may be answered from: guide "Knowledge"
  signIn: { clientId: 'ameen', authorizationEndpoint: 'https://id.demo-bank.example/authorize', tokenEndpoint: 'https://id.demo-bank.example/token' },   // staff: signs them in to the console; customers: for a conversation in WhatsApp
  stepUpAcr: ['mfa'], clockSkewSeconds: 60, maxTokenAgeSeconds: 86400,
}, operator);   // platform staff signed in for this tenant: a new issuer and every change to one
```

A token is accepted only if: it is three base64url segments of at most 8192 characters with a non-empty signature; its header and payload are JSON without repeated member names; `alg` is in the issuer's list; it has a `kid` that names a key of this issuer of the right type; it carries no `crit`, `jwk`, `jku`, `x5u` or `x5c`; the signature verifies; `iss` is exact, `aud` contains a configured audience, `exp` and `iat` are present and in range, `nbf` if present has passed, and `sub` is present. Unsigned tokens (`none`) and tokens under a symmetric algorithm are refused whatever the configuration, because no configuration can list those algorithms.

Putting the configuration an issuer already has changes nothing and writes nothing. Every change and removal is made against the configuration that was read: of two at once, the second gets `conflict` and looks again.

`identity.customerSignInIssuers(scope)` lists the issuers of customers that have a `signIn`: with them a customer signs in for a conversation outside a web page ([WhatsApp](whatsapp.md)). A subject that begins with `line:` is refused in every token: the platform gives such names to whoever writes from a telephone, and a system of the tenant never gets one as its customer.

Key sets are cached for an hour, refreshed at most once a minute per address, and used for up to a day when the issuer cannot be reached; then tokens of that issuer are refused with `unavailable`.

## Roles, permissions, scopes

`PERMISSIONS` and `ROLES` are fixed in code. The second person of a held action needs `actions.confirm`, the outcome of an interrupted write `actions.settle`, the kill switches `switches.set` and `platform.switches.set` (decision [0057](../decisions/0057-second-person-and-interrupted-writes.md)). Tenant roles: `tenant_admin`, `engineer`, `business`, `operations`, `risk`, `privacy`, `security`, `auditor`, `service`, `customer`. Platform roles (`platform:owner`, `platform:operator`, `platform:auditor`) come only from `platformIssuers`. Roles reach a principal from the token (through `roleMap`) and from `identity.roles.assign(scope, { subject, roles, by })`; nobody assigns their own, in person or through a key or agent they stand behind, nobody assigns a role that carries a permission they lack, and a credential nobody answers for (a service token, a key such a service issued) assigns none. `status: 'disabled'` shuts a subject out of the tenant. Setting a disabled subject back to `active` lets them sign in with whatever their token brings, which cannot be known at that moment; so it needs every permission of the roles they were last assigned and of every role the issuer's role map for that kind of subject can give. Everything not granted is denied.

`agents.register`, `roles.assign`, `exchanges.configure` and `access.set` take `{ ifVersion }` as their last argument: the `version` that the lists, `get`, `assignment` and `access.read` give with each record, 0 for none. With it a record that was changed since is not written over (`conflict`).

`list`, `get` and `roles.assignment` take no caller and check nothing: authorise the caller (`keys.read`, `identity.read`, `roles.read`, `tenant.read`) before returning what they give.

A permission containing a colon is a scope check: `authorize(scope, principal, 'action:orders.cancel')` passes when the principal's scopes include `action:orders.cancel`, `action:orders.*` or `action:*`.

## Agents

```ts
await identity.agents.register(scope, { id: 'orders', displayName: 'Orders', scopes: ['action:orders.*'], by: engineer });
const agent = await identity.agents.principalOf(scope, 'orders', principal);   // forbidden if unknown or disabled
```

The third argument is the authenticated principal the agent serves; the person behind it is carried on the agent's principal as `responsible`.

An agent acts through its scopes only and never holds a role permission.

## Customer token exchange

`identity.exchangeCustomerToken(scope, principal, audience)` returns a short-lived `DelegatedCredential` when the principal is the customer (or the customer's external agent), still carries its token, and the tenant configured an exchange for that audience with `identity.exchanges.configure(scope, { audience, exchanger: 'main', settings, by })`. In every other case it is `credential_missing`. The adapter that talks to a token service is `createTokenExchanger` of the action gateway; the server registers it as `token-service`, and the setting `service` names one of the operator's token services ([server guide](server.md)).

## Host names

`identity.hosts.bind(scope, 'chat.demo-bank.example', operator)` is an act of the platform's operator (`platform.tenants.manage`): nothing here can tell who owns a name. A tenant's own staff bind one through the change `identity.host.change`, which two people make and which needs a TXT record that `identity.changes.hostChallenge(scope, host)` states. `unbind` is the tenant's own (`tenant.manage`) and never removes a name that has since gone to another tenant. Reserved names are bound to nobody.

Platform staff act in a tenant with a token of a platform issuer that names that tenant in the issuer's `tenantClaim`; there is no sign-in that is valid in every tenant.

## Limits of what this does

An issuer's keys and role map decide who everybody in a tenant is. So it is made by the platform's operator with `put`, or by two people of the tenant through the change `identity.issuer.change` (`identity.changes`, decision [0058](../decisions/0058-issuers-and-hosts-by-two-people.md)), and by nobody in the tenant alone. An issuer's name has no proof of ownership; `identity.issuer.configured` in the ledger carries digests of the keys and the role map.
Failed sign-ins are recorded one by one and are not rate-limited yet. One person with two subject ids at the identity provider is two people here. The key-set fetcher does not check target addresses against private ranges; wrap it with the outbound guard. The platform is designed to support compliance with access-control requirements; using it does not by itself make a deployment compliant.
