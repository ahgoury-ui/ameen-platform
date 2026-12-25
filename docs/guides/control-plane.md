# Control plane and console

`@ameen/control-plane` is the admin API; `apps/console` is the console over it. The server serves both under `/admin` from its own origin. Decisions 0056 to 0064.

## Try it

```
npm ci
npm run start:demo
```

- A tenant's console: `http://demo-shop.localhost:8080/admin`, and the same for `demo-bank`, `demo-hotel`, `demo-clinic`.
- The operator's: `http://platform.localhost:8080/admin`.

"Sign in" leads to a page where you choose who to be. The people are made up and there is no password. For a change that two people make, sign in as `demo-admin`, ask for it, sign out, sign in as `demo-admin-2` and decide. `demo-auditor` sees the read-only portal.

## Set it up

1. **The operator.** Set `consoleHost` and `platformIssuers` in the [operator's settings](server.md), with `signIn` on the issuer and the role `platform:owner` in its role map for at least two people. A platform token names the platform by the id `ameen-platform` in the issuer's `tenantClaim`; `signIn.tenantParameter` sends the wanted tenant along to an identity provider that supports it.
2. **The identity provider.** Register a public client with PKCE and the redirect address `https://<host>/admin/session/callback` for each host. The identity token must hold the subject and the roles, and be at most 3800 characters long.
3. **A tenant.** In the operator's console: make the tenant (`provisioning`), then its host name and staff issuer under "Sign-in of a tenant", each decided by a second person, then set it to `active`.
4. **Its staff** do the rest in their own console: connectors, bindings, the first rule set, consent texts, retention, channel.

`APP_ENV=production` needs `https` in front; the console's cookie is not kept without it.

## Roles

| Role | In short |
|---|---|
| `tenant_admin` | everything in the tenant, but no change alone that needs two |
| `engineer` | connectors, bindings, agents, models; proposes |
| `business` | overlays; proposes |
| `operations` | conversations, held and interrupted actions, kill switch |
| `risk` | rule sets; approves changes; reviews emergencies |
| `privacy` | consent, data requests, retention |
| `security` | keys, issuers, roles, kill switch, emergencies |
| `auditor` | reads everything; changes nothing |
| `platform:owner` | runs the deployment |
| `platform:operator` | sees tenants and their use |
| `platform:auditor` | reads the ledgers |

The exact permissions are in `ROLES` of `@ameen/identity`. `GET /admin/openapi.json` names the permission of every endpoint. An endpoint that needs one you do not hold is not on your screens, and is refused if called.

**The auditor's portal** is the same console with what an auditor may read: the ledger and its verification, changes and who decided them, roles, keys, rules, conversations. Customers' names and data are masked there. Verifying the ledger writes nothing to it; reading personal data does, for everybody.

## The API

Tenant endpoints are at the tenant's host, the operator's under `/admin/api/platform` at `consoleHost`. For a script, a member of staff sends their token:

```
curl -H "authorization: Bearer $TOKEN" https://shop.example/admin/api/tenant
```

API keys, customers, services and agents are refused. Lists take `limit` (at most 100) and `cursor`. A body is JSON with exactly the fields that are described; an unknown field is refused. Errors are as in the [public API](server.md), with a `detail` where a request was invalid or came too late.

| Section | Endpoints |
|---|---|
| Tenant, kill switch | `/tenant`, `/switches` |
| Keys | `/keys` |
| Sign-in and hosts | `/issuers`, `/hosts`, `/exchanges` |
| Roles, agents | `/roles`, `/agents` |
| Packs | `/packs`, `/overlays` |
| Actions, connectors | `/actions`, `/bindings`, `/connectors` |
| Policies, models, usage | `/policies`, `/models`, `/usage` |
| Approvals, emergencies | `/changes`, `/break-glass` |
| Conversations | `/conversations/search`, `/held-actions`, `/unfinished-actions` |
| People's data | `/consent`, `/data-requests`, `/retention` |
| Audit | `/audit` |
| Configuration as code | `/bundle` |
| The platform | `/platform/tenants`, `/platform/releases`, `/platform/switches`, `/platform/changes`, `/platform/audit` |

## A change that two people make

1. Someone asks: `POST …/changes` with a `reason`. The content is checked and stored; nothing changes.
2. Someone else looks at it under "Changes", which shows what would come into force beside what is, and approves or rejects it.
3. It is applied, once, and only if what it replaces is still in force. Otherwise it fails and is asked for again.

Which changes need two people, and why: decision [0061](../decisions/0061-which-changes-need-a-second-person.md).

## Export, import, roll back

```
POST /admin/api/bundle/export      {}                              the signed bundle
POST /admin/api/bundle             { "bundle": … }                 checked and kept; answers its digest
POST /admin/api/bundle/compare     { "digest": … }                 what it would change
POST /admin/api/bundle/changes     { "digest": …, "reason": … }    asks for it to come into force
POST /admin/api/bundle/rollback    { "reason": … }                 asks for what was in force before the latest bundle
```

A bundle belongs to one tenant and is signed by this platform. It holds hosts, issuers, connectors, bindings, overlays, rules, consent texts, retention, model limits, channel settings, agents, exchanges and roles. **It does not hold** API keys, values of secrets, the kill switch, the ledger, conversations, consents people gave, data requests or usage. A bundle made before the signing key was changed is refused unless the earlier public key is still known. Decision [0062](../decisions/0062-tenant-bundles.md).

## Erase and restore a tenant

1. Export its bundle, and its ledger if it has to be kept.
2. Suspend it and wait 15 minutes.
3. Ask for the erasure; a second person approves; apply it. Everything the store holds of the tenant is gone. The decision stays on the platform's ledger.
4. To bring it back, ask for a restore from the bundle under the same id. It ends `suspended`: look at it, then set it to `active`. Issue new API keys.

Backups of the database still hold the tenant until they are replaced.

## When something went wrong

- **An action whose outcome nobody knows** ("Interrupted actions", alert `unfinishedWrites`): look in the system itself, then record what you found. The platform never sends it again.
- **A damaged ledger**: the tenant's recorded operations are refused. The operator's console shows the damage. Restore a backup that verifies, or let two people decide to go on with the damage on record (decision [0059](../decisions/0059-recovery-of-a-damaged-ledger.md)).
- **Stop everything for a tenant**: "Kill switch". One person may. `safe` keeps answers without models and writes, `stopped` refuses every message.
- **Nobody of a tenant can sign in**: two of the operator's people set its issuer.
- **An emergency**: a break-glass grant stands in for the second person for a rule set, and waits for a review afterwards.

## Not here

- **Complaints**: a pack can have an action that takes one to the tenant's own system. The platform keeps no register of them, so there is nothing to show.
- **Guardrails**: the guards are built in and have no settings. What they did is in the trace of a conversation.
- **Knowledge**, the onboarding wizard, imports of API descriptions: later work packages.

## Known limits

- Signing out here does not sign out at the identity provider.
- A token that was stolen from a script of staff works until it expires; shut the person out under "Roles" to end it at once.
- Retention and models change for new data at once; data over the new limit goes with the next round of the worker.
- An import that fails half way leaves the parts it reached. The history shows it, and rolling back is one step.
- The name of an issuer has no proof of ownership (0058).
- The Arabic texts were not reviewed by a native speaker, and the console was not tried with a screen reader.
