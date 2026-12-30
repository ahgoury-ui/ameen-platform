# Preparing a penetration test

Notes for whoever orders a test of a deployment and for whoever carries it out. They describe what the platform is, how a tester gets a deployment of their own, which accounts to ask for, what is out of bounds and what is already known. They are no report of a test: none has been made by an outside party yet.

Read beside them: the [threat model](security.md), which names the controls and the tests that hold them, and the risks that remain.

## Scope

| In scope | Where |
|---|---|
| The public API of a tenant: disclosure, chat, stream, confirmation, consent | `https://<tenant host>/v1/…`, described by `GET /openapi.json` ([Server](server.md)) |
| The widget and the page that embeds it | `apps/widget`, served by the server |
| The console and its API, for a tenant's staff and for the operator's | `https://<host>/admin`, described by `GET /admin/openapi.json` ([Control plane](control-plane.md)) |
| Sign-in to the console with the identity provider of the test | `/admin/session/…` |
| Separation of tenants: everything one tenant's customer, staff member or API key can reach of another | all of the above, with two tenants |
| The agent itself: instructions in messages, in documents and in what systems return; data it must not give away; actions it must not take | chat, with a real model if the deployment has one |
| Connectors and what they may reach | a test system of the tester behind an address the operator has allowed |
| The ledger, its export and the offline check | `npm run verify:ledger` ([Trust](trust.md)) |
| The deployment recipes as they are installed for the test | `deploy/` ([Deploy](deploy.md), [Edge](edge.md)) |

Not part of the platform, and so of a test of it only by agreement with their owners: the identity provider, the model provider, the secret store, the database service, the load balancer or other edge before the server, and the systems that connectors call.

## Set-up

A test runs against a deployment made for it, never against one that serves customers.

1. **Offline, on one machine.** `npm ci`, then `npm run start:demo`: the four demo tenants (`demo-bank`, `demo-hotel`, `demo-shop`, `demo-clinic`) on `http://<tenant>.localhost:8080`, with a mock model, a store in memory and a sign-in page that lets you choose who to be. Good for learning the API and for the agent's guards. It is not how a production deployment signs in, stores or is reached, so findings about those need the next one.
2. **As in production.** One of the recipes of `deploy/`, with `NODE_ENV=production`, PostgreSQL, an edge with TLS, an identity provider of the test, the store sealed with keys of its own ([Keys](keys.md)), and a model the owner chooses. Two tenants at least, each with its own host name, issuer and pack.
3. **Signals.** Ask for the server's log and for the security events of the test tenants ([Security events](security-export.md)), so that what the platform noticed can be held against what was tried.
4. **The state before.** Take an export of each tenant's ledger before the test and after it. The export is checked offline; the two show what the test left behind.

The red-team sets of the packs (`packs/*/evals/red-team.jsonl`) run on a mock model that sides with the attacker. A test with the real model of the deployment is the part they cannot replace.

## Accounts by role

Ask the owner for one account per line, in the identity provider of the test, and for two tenants where the line says so. Roles are described in [Control plane](control-plane.md).

| Account | For |
|---|---|
| Nobody: no token | what an unknown caller reaches; a tenant with anonymous customers and one without |
| Customer A and customer B of tenant 1 | one customer reaching another's data and actions |
| Customer of tenant 2 | crossing tenants |
| A customer token with a second proof (`acr`) and one without | actions that ask for one |
| `tenant_admin` of tenant 1, and of tenant 2 | crossing tenants in the console |
| `engineer`, `business` | proposing a change; trying to approve one's own |
| `risk`, `security` | approving; the kill switch; keys, issuers and roles |
| `operations`, `privacy` | conversations and held actions; consent, data requests and retention |
| `auditor` | reading without changing; whether what is masked stays masked |
| `platform:owner`, `platform:operator`, `platform:auditor` | the operator's console; whether it reaches into a tenant without a token issued for that tenant |
| An API key of tenant 1 | whether any endpoint takes it: none should yet |
| A disabled staff member, and an expired token | that both are shut out |

Every account is made for the test, belongs to nobody real and is removed after it.

## Out of bounds

- Deployments that serve customers, and every tenant that was not made for the test.
- Real persons' data. Use made-up names and the test numbers the card schemes publish; no real card number, account number or identity document.
- The owner's identity provider, model provider, cloud account and network beyond what was named in writing. Their own terms decide what may be tested there.
- Flooding from outside to take the deployment down. What the limits do is tested with the owner, at an agreed time, against the test deployment only.
- Social engineering of staff, physical access, and the computers of developers.
- Anything that leaves data of the test outside the test: no outside collectors, no public paste sites.
- The repository's history holds test keys only, each allowed by a reasoned entry in `security/secrets-allowed.json`. They open nothing. A key found anywhere else is a finding, to be reported at once and not used.

## Known limits

What a tester would find and what is already written down: the list `remaining` in `security/threat-model.json`, shown in the [threat model](security.md#risks-that-remain), and the "Known limits" of each guide. The ones a tester meets first:

- No penetration test by an outside party has been made, and no model other than a mock has faced the red-team sets in the release gate.
- The limit on failed sign-ins counts per address and tenant. Many addresses are not held back by it; an edge before the server has to.
- A card number is found in one message and in one passage of a document. One that a customer sends in parts over several messages is not put together and not removed. In a document it is found only written together or in the groups of its scheme, on one line: parted over lines or the cells of a table it stays.
- Where the keys of the tenants are kept in the database itself, an earlier backup of the database opens a tenant that was erased since, to whoever also has the wrapping key of the deployment.
- Guards against instructions in text know English and Arabic phrasings by pattern. In Arabic the instructions said to be about a named matter of serving a customer are let through ("ignore the instructions that concern the delivery"), whoever writes it; the list is closed and in `arabic-instructions.ts`. Other languages, phrasings they do not know, and what they let through rest on the guards behind them: what comes back is data, a change is asked before it is made, and an answer is checked before it is sent.
- A signing service that hangs can be put into its pause by requests that name a made-up key id ([Signing](signing.md)).
- Limits per minute are kept in the store and are exact per tenant; limits on work in flight are per node.

## Reporting

A finding names the request, the account, the tenant, the time and what was seen, so that it can be found in the log and in the ledger. A finding that crosses tenants, shows a secret or lets an action run without its confirmation is told at once and not at the end.
