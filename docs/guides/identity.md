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
});
```

Call it outside any tenant's flow. `identity.resolveTenant`, `authenticate`, `authorize` and `exchangeCustomerToken` are the kernel port; `apiKeys`, `issuers`, `hosts`, `roles`, `agents`, `exchanges` and `access` are administration, each taking a tenant scope and the acting `ActorRef`. The caller checks the administrator's permission (`authorize`) before calling them.

## A request, step by step

```ts
const tenantId = await identity.resolveTenant({ credential, host });   // throws, or names one tenant
// load the tenant, then inside withTenant(tenant, …):
const principal = await identity.authenticate(scope, credential);
await identity.authorize(scope, principal, 'config.propose');          // or 'action:orders.cancel'
```

| Credential | Tenant | Principal |
|---|---|---|
| `{ kind: 'api_key', key }` | the tenant in the key | `service`, id `api-key:<key id>`, the key's roles and scopes |
| `{ kind: 'bearer', token }` | the tenant of the token's issuer, or the tenant a platform issuer's claim names | what the issuer signs in: `staff`, `customer`, `external_agent` or `service` |
| `{ kind: 'none' }` | the tenant the host is bound to | refused, unless the tenant set `access.anonymousCustomers`; then an anonymous customer |

An invalid credential is `unauthenticated` and nothing else is tried. No credential and no bound host is `tenant_missing`. A valid credential at another tenant's host is `tenant_scope_violation`. A tenant that is not `active` does not resolve. All refusals look alike to the caller; the reason is in the ledger entry (`identity.tenant.refused`, `identity.authentication.refused`, `identity.access.denied`).

## API keys

```ts
const { key, info } = await identity.apiKeys.issue(scope, { name: 'website', roles: ['service'], scopes: ['action:orders.*'], expiresInDays: 90, actor });
key.reveal();   // amk1.<tenant>.<key id>.<secret>: shown now, stored nowhere
await identity.apiKeys.rotate(scope, info.id, { actor, overlapHours: 24 });
await identity.apiKeys.revoke(scope, info.id, actor);
```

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
  stepUpAcr: ['mfa'], clockSkewSeconds: 60, maxTokenAgeSeconds: 86400,
}, actor);
```

A token is accepted only if: it is three base64url segments of at most 8192 characters with a non-empty signature; its header and payload are JSON without repeated member names; `alg` is in the issuer's list; it has a `kid` that names a key of this issuer of the right type; it carries no `crit`, `jwk`, `jku`, `x5u` or `x5c`; the signature verifies; `iss` is exact, `aud` contains a configured audience, `exp` and `iat` are present and in range, `nbf` if present has passed, and `sub` is present. Unsigned tokens (`none`) and tokens under a symmetric algorithm are refused whatever the configuration, because no configuration can list those algorithms.

Key sets are cached for an hour, refreshed at most once a minute per address, and used for up to a day when the issuer cannot be reached; then tokens of that issuer are refused with `unavailable`.

## Roles, permissions, scopes

`PERMISSIONS` and `ROLES` are fixed in code. Tenant roles: `tenant_admin`, `engineer`, `business`, `operations`, `risk`, `privacy`, `security`, `auditor`, `service`, `customer`. Platform roles (`platform:owner`, `platform:operator`, `platform:auditor`) come only from `platformIssuers`. Roles reach a principal from the token (through `roleMap`) and from `identity.roles.assign(scope, { subject, roles, actor })`; nobody assigns their own. Everything not granted is denied.

A permission containing a colon is a scope check: `authorize(scope, principal, 'action:orders.cancel')` passes when the principal's scopes include `action:orders.cancel`, `action:orders.*` or `action:*`.

## Agents

```ts
await identity.agents.register(scope, { id: 'orders', displayName: 'Orders', scopes: ['action:orders.*'], actor });
const agent = await identity.agents.principalOf(scope, 'orders');   // forbidden if unknown or disabled
```

An agent acts through its scopes only and never holds a role permission.

## Customer token exchange

`identity.exchangeCustomerToken(scope, principal, audience)` returns a short-lived `DelegatedCredential` when the principal is the customer (or the customer's external agent), still carries its token, and the tenant configured an exchange for that audience with `identity.exchanges.configure(scope, { audience, exchanger: 'main', settings, actor })`. In every other case it is `credential_missing`. The adapter that talks to a token service implements `TokenExchangePort`; none ships yet.

## Limits of what this does

Failed sign-ins are recorded one by one and are not rate-limited yet. One person with two subject ids at the identity provider is two people here. The key-set fetcher does not check target addresses against private ranges; wrap it with the outbound guard. The platform is designed to support compliance with access-control requirements; using it does not by itself make a deployment compliant.
