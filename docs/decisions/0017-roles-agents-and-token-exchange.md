# 0017 — Roles and permissions, agent identity, customer token exchange

Date: 2026-12-24. Work package: WP04.

## Roles and permissions

- **A fixed vocabulary.** `PERMISSIONS` is a frozen list in code (`config.propose`, `config.approve`, `policy.propose`, `policy.approve`, `keys.manage`, `roles.manage`, `break_glass.use`, `audit.read`, `chat.use`, `platform.tenants.manage`, …). `ROLES` maps each built-in role to permissions. A tenant decides who holds which role; it cannot define roles or permissions. Custom roles were left out: every one is a new way to combine the two halves of a two-person change.
- **Deny by default.** `authorize` resolves only when the principal belongs to the scope's tenant, its sign-in has not expired, the permission exists and one of its roles holds it. An unknown permission is refused even to an administrator; an unknown role name gives nothing (looked up with `Object.hasOwn`, so `__proto__` and `constructor` are just unknown names). Every refusal is recorded as `identity.access.denied`, including the refusal of a sign-in that has expired (`principal_expired`): a token accepted within the tolerated difference between clocks after its `exp` gives a principal that expired at `exp`, and every `authorize` refuses it and says so in the ledger.
- **Tenant roles:** `tenant_admin`, `engineer`, `business`, `operations`, `risk`, `privacy`, `security`, `auditor`, `service`, `customer`. No tenant role holds a `platform.*` permission.
- **Platform roles** are named `platform:owner`, `platform:operator`, `platform:auditor`. They can only come from an issuer in `platformIssuers`, which the operator configures at start. A tenant's issuer cannot map to them (`issuers.put` refuses), a tenant's role assignment cannot name them, an API key cannot carry them, and a subject id from a tenant's issuer may not start with `platform:` (platform staff are `platform:<sub>`), so a tenant cannot mint a principal that looks like platform staff.
- **Where roles come from.** From the token: only names in the issuer's `roleClaim` that its `roleMap` maps, and only to roles that exist. From the tenant: `roles.assign` (space `identity.assignments`), for staff and services of the tenant's own issuer. **Nobody sets their own roles**, directly or through any credential they stand behind (below). An assignment with `status: disabled` stops that subject from signing in to the tenant. Customers hold no roles, whatever their token says; a customer principal is treated as holding `customer`.
- **One issuer per kind of subject per tenant** (staff, customer, external agent, service), so a subject id names one person; two issuers could each say who "1234" is.
- Roles `tenant_admin` and `risk` hold both `policy.propose` and `policy.approve`. That does not let one person do both: maker–checker compares identities (decision 0020).

## Agent identity

Every agent is registered per tenant (`identity.agents`) under its own id with **scopes** such as `action:orders.*`. `agents.principalOf` builds the principal the agent acts as from that registration at that moment, and from nothing the agent, a pack or a model says. An agent that is not registered or is disabled has no principal (`forbidden`, recorded).

- A scope is `namespace:name`, where the name may end in `.*`, or `namespace:*`. `authorize(scope, principal, 'action:orders.cancel')` checks scopes; a permission without a colon checks roles.
- **Safe default:** an agent holds no role permissions at all, whatever its principal's `roles` say; it is registered with exactly the scopes given, and with none it may do nothing. Roles are never scopes: a tenant administrator is not thereby allowed to run actions as an agent.
- Tokens of `service` and `external_agent` issuers bring scopes from `scopeClaim` (default `scope`), kept only when they fit the scope grammar. Limiting an external agent's token scopes by a tenant-side registration is left to WP07, where external agents are defined.

## Customer token exchange

The kernel's `exchangeCustomerToken(scope, principal, audience)` is implemented here as a decision and a port, not as a network client:

- `TokenExchangePort.exchange(scope, { subjectToken, subject, audience, settings })` is what an adapter implements (for example RFC 8693). The server passes adapters by name in `exchangers`; a tenant's setting (`exchanges.configure`) names one per audience and carries non-secret settings.
- **Default: no credential.** With no exchanger registered, no setting for the audience, a principal without `subjectToken` (a stored principal has lost it), a principal that is not the customer or the customer's own external agent, an expired sign-in or another tenant's principal, the result is `credential_missing`, recorded as `identity.exchange.refused`. The subject token is not handed to any adapter in those cases.
- What an adapter returns is checked too: the audience must be the one asked for, and the lifetime must be positive and at most one hour. An adapter failure is also `credential_missing`; its message is not passed on.
- **Not built:** the RFC 8693 adapter itself. It needs the outbound guard and secret references of WP06 and is left there.

## Anonymous customers

`authenticate` with no credential is refused unless the tenant has set `access.anonymousCustomers`; then it is a `customer` principal `anonymous` at auth level `anonymous`. No token can sign anyone in under that id: a subject `anonymous` is refused (`subject_reserved`), like the `platform:` and `api-key:` prefixes. Off by default, because a host name alone would otherwise open a conversation.

## Changes after review round 1

### Who may give what

- **Every administrative call authorises its caller inside**: `roles.assign` needs `roles.manage`; keys `keys.manage`; issuers and exchange settings `identity.manage`; `access.set` and releasing a host `tenant.manage`; registering an agent `actions.manage`; binding a host and entering a new issuer name `platform.tenants.manage`. The caller is a `Principal`, never a name the caller supplies.
- **Nobody hands out more than they hold** (`checkGrant`). The roles given to a key must not carry a permission the giver lacks at that moment. A scope given to a key or an agent must be covered by the giver's own scopes, unless the giver holds the new permission **`scopes.grant`** (`tenant_admin`, `engineer`): scopes are what agents and services act through, and the people who set them up hold none themselves. Refused with `forbidden` (`grant_exceeds_own`), recorded. In review, a `security` user issued a `tenant_admin` key and used it to give themselves `tenant_admin`.
- **The person behind a credential** (`Principal.responsible`): for a key, whoever issued it, through any chain of keys (decision 0015); for an agent, the person behind the principal it acts for (`agents.principalOf(scope, id, actingFor)`), or the customer. Identity sets it; no caller can.
- **`roles.assign` refuses when the subject is the caller or the person behind the caller's credential** (`own_roles`), so a key or an agent is no way to one's own roles. The record names the credential and the person (`onBehalfOf`).
- **When someone loses a role**, credentials they made keep what they were given until revoked (decision 0015, with the reason); disabling the person stops their keys at once.
- A role map may hold up to 64 entries, as an issuer configuration allows; the 16-role check that refused a map of 17 applied the limit of a role list to it.

### Platform staff in a tenant

A token of a platform issuer **must name the tenant it is for** (the issuer's `tenantClaim`), and is accepted in that tenant only. A platform token that names no tenant is refused by `authenticate` in every tenant (`tenant_not_named`); in review such a token was accepted in every tenant with `platform:owner`. So platform staff act in a tenant through an explicit sign-in for that tenant, issued by the operator's identity provider, and every act is in that tenant's ledger under `platform:<sub>`. A platform issuer configured without `tenantClaim` signs nobody in to any tenant.

### Known ways round, left open

- **Issuer configuration is one person's act.** Someone with `identity.manage` can replace the keys of the tenant's staff issuer with keys they hold, mint a token for any member of staff, and so be both maker and checker. A *new* issuer name now needs the platform operator, which closes taking over another name, not changing the keys of one's own. Making issuer configuration an approval-bound change needs a kind registered where identity and policy are composed (the server), and a console to approve it in: **assigned to WP10**. Until then: `identity.issuer.configured` is in the ledger with the key source, and a tenant should give `identity.manage` to people who do not hold `policy.approve` or `config.approve` (the built-in `security` role holds `config.approve`; `tenant_admin` holds everything).
- **External agents** bring scopes from their token; bounding those by a tenant-side registration is WP07, as before.
