# 0017 — Roles and permissions, agent identity, customer token exchange

Date: 2026-12-24. Work package: WP04.

## Roles and permissions

- **A fixed vocabulary.** `PERMISSIONS` is a frozen list in code (`config.propose`, `config.approve`, `policy.propose`, `policy.approve`, `keys.manage`, `roles.manage`, `break_glass.use`, `audit.read`, `chat.use`, `platform.tenants.manage`, …). `ROLES` maps each built-in role to permissions. A tenant decides who holds which role; it cannot define roles or permissions. Custom roles were left out: every one is a new way to combine the two halves of a two-person change.
- **Deny by default.** `authorize` resolves only when the principal belongs to the scope's tenant, its sign-in has not expired, the permission exists and one of its roles holds it. An unknown permission is refused even to an administrator; an unknown role name gives nothing (looked up with `Object.hasOwn`, so `__proto__` and `constructor` are just unknown names). Every refusal is recorded as `identity.access.denied`.
- **Tenant roles:** `tenant_admin`, `engineer`, `business`, `operations`, `risk`, `privacy`, `security`, `auditor`, `service`, `customer`. No tenant role holds a `platform.*` permission.
- **Platform roles** are named `platform:owner`, `platform:operator`, `platform:auditor`. They can only come from an issuer in `platformIssuers`, which the operator configures at start. A tenant's issuer cannot map to them (`issuers.put` refuses), a tenant's role assignment cannot name them, an API key cannot carry them, and a subject id from a tenant's issuer may not start with `platform:` (platform staff are `platform:<sub>`), so a tenant cannot mint a principal that looks like platform staff.
- **Where roles come from.** From the token: only names in the issuer's `roleClaim` that its `roleMap` maps, and only to roles that exist. From the tenant: `roles.assign` (space `identity.assignments`), for staff and services of the tenant's own issuer. **Nobody sets their own roles**, directly or through an agent acting for them. An assignment with `status: disabled` stops that subject from signing in to the tenant. Customers hold no roles, whatever their token says; a customer principal is treated as holding `customer`.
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

`authenticate` with no credential is refused unless the tenant has set `access.anonymousCustomers`; then it is a `customer` principal `anonymous` at auth level `anonymous`. Off by default, because a host name alone would otherwise open a conversation.
