# 0017 — Roles and permissions, agent identity, customer token exchange

Date: 2026-12-24. Work package: WP04.

> Since WP10: issuer configuration is under maker–checker. See decision 0058.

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

- **Issuer configuration** was left here in round 1 as one person's act, with the advice to give `identity.manage` to people who do not approve changes. That advice could not be followed with the built-in roles (`security` holds `identity.manage` and `config.approve`), and the hole was worse than stated. Closed in round 2: see "Issuer configuration" below.
- **External agents** bring scopes from their token; bounding those by a tenant-side registration is WP07, as before.

## Changes after review round 2

### Issuer configuration

In review, a `security` user mapped their own group to `tenant_admin` in the tenant's staff issuer and signed in again as an administrator; and replaced the issuer's keys, signed in as two people and activated a rule set alone.

- **Every change to an issuer needs `platform.tenants.manage`** beside `identity.manage`: a new issuer, and any change to an existing one. Keys, role map, role claim and kind of subject decide who everybody is and what they hold; audiences, algorithms, authorised parties, step-up classes, clock tolerance, token age, scope claim and tenant claim decide which tokens are accepted and at what level. **Nothing in an issuer's configuration is free of consequence for security, so nothing is left for the tenant to change alone.** With `identity.manage` alone a tenant can: put the configuration the issuer already has (which changes nothing), remove an issuer, and manage exchange settings.
- This holds **until WP10 puts issuer configuration under maker–checker** (an approval kind registered where identity and policy are composed); then a tenant's two people can do it without the operator.
- **The ledger entry says what was set:** `identity.issuer.configured` carries `keysDigest` (SHA-256 of the key set, or of the address), `roleClaim`, `roleMapDigest`, `roleMapSize` and `configDigest`, so a changed role map or key set shows, and can be compared with a configuration at hand.

### Assigning roles

- **`roles.assign` is bounded like every other grant:** nobody assigns a role that carries a permission they lack, to a subject of any kind (`grant_exceeds_own`). In review a `security` user gave `tenant_admin` to a service whose client they controlled.
- **Roles are assigned by a person:** a member of staff signed in, or a credential a member of staff answers for. A principal with no person behind it (a service token, a key issued by such a service, an agent acting for a customer) assigns no roles at all (`no_person`). Otherwise the service above, given only `security`, could still assign roles to the user who set it up: "nobody sets their own roles" compares people, and a service has none.

### The role that manages keys

`security` could not issue a key with the `service` role, because `service` carries `chat.use` and `security` did not hold it. The bound stays. **`security` now holds `chat.use`**: it is the permission to talk to the tenant's agent as a caller, which every customer holds, and it lets the role that manages keys issue and rotate the ordinary key of a website or an app. A dedicated permission to issue `service` keys was the alternative; it would have been a second way round the bound for one case.

### Every administrative call, and what it can give its caller

Looked at for each: can its effect give the caller, directly or through a credential, a mapping, a second subject or a service, a permission the caller does not hold?

| Call | Needs | Bound on what it gives | Can the caller gain by it? |
|---|---|---|---|
| `apiKeys.issue` | `keys.manage` | roles ⊆ caller's permissions; scopes ⊆ caller's, or `scopes.grant`; ends with the issuing key | No. The key answers to the person behind the caller. |
| `apiKeys.rotate` | `keys.manage` | as `issue`, for whoever rotates | No. |
| `apiKeys.revoke` | `keys.manage` | takes away only | No. (Can stop other people's keys: that is the permission.) |
| `roles.assign` | `roles.manage`, a person | roles ⊆ caller's permissions; not for oneself or the person behind one's credential | No, since round 2. Before: through a service subject. |
| `roles.assign` with `status: disabled` | same | takes away only | No. It can lock out anyone, an administrator included; recorded, and a matter for whom `roles.manage` is given to. |
| `roles.assign` back to `active`, for a disabled subject | same | beside the roles assigned now: the roles the subject was last assigned, and every role an issuer for that kind of subject can map | Corrected in round 3 (below). Before: a `security` user re-enabled a disabled person, who then signed in as `tenant_admin`. |
| `issuers.put` | `identity.manage` and `platform.tenants.manage`; `identity.manage` alone for the configuration the issuer already has, which writes nothing and records nothing | none on the content: it is the operator's act; written only over the version that was read | Corrected in round 3 (below). As written in round 2 this row was wrong: an identical put, written late and without a version, undid the operator's change. |
| `issuers.remove` | `identity.manage` | takes away only | No. It can lock everyone of that kind out. |
| `hosts.bind` | `platform.tenants.manage` | reserved names refused | Not by a tenant. |
| `hosts.unbind` | `tenant.manage` | own names only | No. |
| `access.set` | `tenant.manage` | opens anonymous customers, who hold `chat.use` only | No administrative permission. |
| `exchanges.configure` / `remove` | `identity.manage` | names an exchanger the server registered; settings are passed to it | No permission of the platform. **But see below.** |
| `agents.register` | `actions.manage` | scopes ⊆ caller's, or `scopes.grant`; an agent holds no role permission, whatever is registered | No administrative permission. An engineer can give an agent any action scope: that is what `scopes.grant` is. |
| `ruleSets.store` | `policy.propose` | nothing takes effect | No. |
| `ruleSets.bootstrap` | `policy.approve` | only while no rule set was ever active | One person decides the first rule set (decision 0018). Gives no permission. |
| `ruleSets.requestActivation`, `approvals.submit` | the kind's propose permission, a person | nothing takes effect | No. |
| `approvals.decide` | the kind's approve permission, staff, another person than the maker | | No, while the two are two people. |
| `approvals.apply` | the kind's propose permission | applies what was approved, if still approved against the state in force | No. |
| `breakGlass.open` / `use` | staff, `break_glass.use` and the kind's propose permission | own pending change, within the grant | One person makes a change alone, on record. No built-in role but `tenant_admin` holds both permissions for a rule set; a person who holds two roles that together carry them (`security` with `risk`) can too. |
| `breakGlass.close` | holder, or `break_glass.use` | takes away only | No. |

What the pass found:

1. `roles.assign` had no grant bound and accepted callers with no person: fixed (above).
2. `issuers.put` on an existing issuer: fixed (above).
3. A key issued by a key could outlive it, and survived its revocation: fixed (decision 0015).
4. **Open, for WP06:** `exchanges.configure` passes a tenant's `settings` to the exchanger, together with the customer's own token. No exchanger ships yet. An adapter that took the address of the token service from those settings would let someone with `identity.manage` have customers' tokens sent to an address of their choice. The adapter of WP06 must take addresses and credentials from configuration that is approval-bound or the operator's, pass every address through the outbound guard, and treat `settings` as non-sensitive parameters only. Recorded here as an acceptance item for WP06.
5. **Open, by design:** one person with `roles.manage` can disable any other person in the tenant, and one with `identity.manage` can remove an issuer. Both take access away and give none; both are in the ledger.
6. **Not closable here:** a person with two subject ids at the identity provider; the platform operator, who can do everything above for any tenant and whose acts are in the tenant's ledger.

## Changes after review round 3

### The table above, corrected

- **`issuers.put`.** The row said a tenant's own staff could not gain by it. With `identity.manage` alone, the configuration an issuer already had could be put; that was decided from an early read and written later without a version, so it could land after the operator's change and undo it: the old signing key and role map were back. Now an identical put writes nothing, and every issuer write is made against the version read (decision 0015, "An issuer changed by two at once").
- **Break-glass on a rule set** needs `break_glass.use` and `policy.propose`. Of the built-in roles only `tenant_admin` holds both; so does anyone who holds `security` and `risk` together. The statement was true per role and not per person: who can make a change alone is decided by the roles a person holds in sum.
- **Reads take no caller.** `apiKeys.list` and `get`, `issuers.list`, `hosts.list`, `roles.assignment`, `access.get` and `agents.get` take a tenant scope and check nothing; they are used inside this package and by the composition root. **Whoever exposes them must authorise the caller first** (`keys.read`, `identity.read`, `roles.read`, `tenant.read`). **Acceptance item for WP09:** no route of the server returns one of these without that check, with a test per route.

### Letting someone back in

In review a `security` user set a disabled person back to `active`; that person then signed in with what the issuer's role map gave them, as `tenant_admin`. Disabling takes away. Re-enabling gives, and it gives everything the person's sign-in brings.

- **Setting a disabled subject back to `active` is bounded like a grant** (`grant_exceeds_own`, recorded). Beside `roles.manage`, a person behind the caller and the bound on the roles assigned now, the caller must hold every permission of **the roles the subject was last assigned** (those on the disabled record) and of **every role that an issuer for that kind of subject can map** (the tenant's issuers; the platform's for a `platform:` subject).
- **Said plainly: the roles a token will actually carry cannot be known here.** The token is not there when someone is re-enabled. The bound therefore takes the whole role map of the issuer, which is more than most people get from it. Where the map can give `tenant_admin`, only someone who holds everything `tenant_admin` holds re-enables anyone of that kind.
- **The assignment is written over the one that was read** (`conflict` otherwise), so a re-enabling decided against one state is not written over another.
- **Remaining gap.** "Last assigned" means the roles on the disabled record: whoever disables someone and names fewer roles in the same call lowers what re-enabling later requires on that side; the role-map side is not affected. A role map changed after the re-enabling is the operator's act and is not looked at again. A subject that signs in through no issuer of this tenant has no map to count.

### Exchange settings in the ledger

`identity.exchange.configured` carries `settingsDigest` (SHA-256 of the canonical form of the settings), so a changed setting shows in the ledger and can be compared with one at hand. The acceptance item for WP06 in point 4 above stands unchanged.

### Disabling a service

The keys a disabled service issued are refused at use; keys issued with those keys are left for WP10 (decision 0015, "Keys", round 3).
