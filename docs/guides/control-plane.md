# Control plane and console

`@ameen/control-plane` is the admin API; `apps/console` is the console over it. The server serves both under `/admin` from its own origin. Decisions 0056 to 0065 and 0090.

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
3. **A tenant.** In the operator's console: make the tenant (`provisioning`), then its host name and staff issuer, each decided by a second person, then set it to `active`.
4. **Its staff** do the rest in their own console: connectors, bindings, the first rule set, consent texts, retention, channel. A system the pack does not know is connected with the [wizard](connect-systems.md).

`APP_ENV=production` needs `https` in front; the console's cookie is not kept without it.

## Roles

| Role | In short |
|---|---|
| `tenant_admin` | everything in the tenant, but no change alone that needs two |
| `engineer` | connectors, bindings, agents, models; proposes |
| `business` | overlays; proposes |
| `operations` | conversations, requests for a person, held and interrupted actions, kill switch |
| `desk` | requests for a person, the queues they are in, and workflows that wait for an event, whose values it sees masked; nothing else |
| `risk` | rule sets; approves changes; reviews emergencies |
| `privacy` | consent, data requests, retention |
| `security` | keys, issuers, roles, kill switch, emergencies |
| `auditor` | reads everything, makes packs of evidence (guide [Evidence](evidence.md)); changes nothing |
| `platform:owner` | runs the deployment |
| `platform:operator` | sees tenants and their use |
| `platform:auditor` | reads the ledgers |

The exact permissions are in `ROLES` of `@ameen/identity`. `GET /admin/openapi.json` names the permission of every endpoint. An endpoint that needs one you do not hold is not on your screens, and is refused if called.

**The auditor's portal** is the same console with what an auditor may read: the ledger and its verification, changes and who decided them, roles, keys, rules, conversations. Customers' names and data are masked there. Verifying the ledger writes nothing to it; reading personal data does, for everybody.

**Models and their reports.** At a tenant, "Models and their reports" lists the models that answer or answered its customers, with their stages, what the last report found for each of its packs and languages, the cases that failed, and whether a model may propose changes. The platform's auditor sees the same for all packs under "Models", with who asked for, approved and carried out each stage. The signature of a report is one of three:

| Shown | Meaning |
|---|---|
| valid | It is as it was signed, and about this model |
| not valid | It was changed, is missing, was signed with another key, or is about another model. It counts as none and its content is not shown |
| cannot be checked now | The keys are away. Until they are back it counts as none too |

What a tenant is not shown, and why: decision [0090](../decisions/0090-models-for-auditors.md).

## The API

Tenant endpoints are at the tenant's host, the operator's under `/admin/api/platform` at `consoleHost`. For a script, a member of staff sends their token:

```
curl -H "authorization: Bearer $TOKEN" https://shop.example/admin/api/tenant
```

API keys, customers, services and agents are refused. Lists take `limit` (at most 100) and `cursor`. A `PUT` that replaces something as a whole takes the `version` you read with it, or 0 for something new, and answers 409 when it has changed since; what an optional field does not say stays as it is. A body is JSON with exactly the fields that are described; an unknown field is refused. Errors are as in the [public API](server.md), with a `detail` where a request was invalid or came too late.

| Section | Endpoints |
|---|---|
| Tenant, kill switch | `/tenant`, `/switches` |
| Keys | `/keys` |
| Sign-in and hosts | `/issuers`, `/hosts`, `/exchanges` |
| Roles, agents | `/roles`, `/agents` |
| Packs | `/packs`, `/overlays` |
| Actions, connectors | `/actions`, `/bindings`, `/connectors` |
| Connecting a system | `/connect/drafts`; see [Connect your own system](connect-systems.md) |
| Policies, models, usage | `/policies`, `/policies/check`, `/policies/effect`, `/models`, `/models/evidence`, `/usage` |
| Cost and quality by the day | `/costs`, `/quality` (`days`, 1 to 90), `/quality/evaluations` |
| Plan, use, invoices | `/plan`, `/plan/periods` (guide [Usage and plans](usage-and-plans.md)) |
| Approvals, emergencies | `/changes`, `/changes/:id/effect`, `/break-glass` |
| Conversations | `/conversations/search`, `/held-actions`, `/unfinished-actions` |
| Workflows | `/workflow-runs`, `/workflow-runs/:id`, and `decision`, `event` and `end` below one |
| Requests for a person | `/cases`, `/cases/:id`, and `take`, `message`, `suggestions`, `note`, `still`, `put-back` and `end` below one; the queues: `/handoff`, `/handoff/changes`, `/handoff/off` |
| WhatsApp | `/whatsapp`, `/whatsapp/changes`, `/whatsapp/off`, `/whatsapp/number` (guide [WhatsApp](whatsapp.md)) |
| Voice | `/voice`, `/voice/changes`, `/voice/off` (guide [Voice](voice.md)) |
| Telephone | `/calls`, `/calls/changes`, `/calls/off` (guide [Telephone](telephone.md)) |
| People's data | `/consent`, `/data-requests`, `/retention` |
| Audit | `/audit` |
| Security events to a SIEM | `/security-export`; guide [Security events](security-export.md) |
| Knowledge | `/knowledge/sources`, `/knowledge/answers`, `/knowledge/search`; for pictures `…/page`, `…/original` and `…/figures` of a source (guide [Knowledge](knowledge.md)) |
| Receipts, evidence for auditors | `/receipts`, `/evidence/frameworks`, `/evidence/packs` (guide [Evidence](evidence.md)) |
| Configuration as code | `/bundle` |
| Trials of the platform | `/platform/trials`, and `sign-up`, `sign-up/close`, `find` and `:id/end` below it (guide [Self-serve trials](trials.md)) |
| The platform | `/platform/tenants`, `/platform/usage`, `/platform/plans`, `/platform/invoices`, `/platform/models`, `/platform/models/evidence`, `/platform/releases`, `/platform/switches`, `/platform/changes`, `/platform/audit` |

## Cost and quality

**Cost** shows the budget that holds now with what is used of it, and by day, model and channel what calls cost and how many tokens they took. **Quality** shows how messages ended, how many drafted answers the platform's own check held back, how many attacks were blocked, and what the signed evaluation reports found. Both are counted from the records of the tenant alone, by the day of the budget's time zone; sums are kept for 400 days. After a very busy time a view may say that not everything is counted yet: the caretaker goes on, and so does the next look. Calls from before the channel was recorded have `not known` there. After a ledger lost its end and two people had it go on, the view of quality does not count the records that have numbers it has counted before; until the ledger is as long as it was, the view says that not everything is counted.

## Writing rules

Under **Rules**, "Write rules" starts from the rules in force. Each rule and each limit is a row: its conditions, its effect, its reason and its place. "Show as JSON" gives the same rules as text, and back. What the editor has no field for stays as it was. The server checks everything again; what is wrong is said at the row it is about.

1. "Show the effect" tries the rules on past requests: how many cannot be told, how many would be different and how, how many the same (guide [Policy](policy.md#the-effect-of-a-change-on-past-requests)).
2. "Store these rules", then ask for them to be put in force.
3. The second person sees the effect with the change. Where nobody made it, or the rules in force are others by now, they make it there: without it an approval is refused.

`POST /policies/effect` takes `{ "content": …, "days": 30 }` and `POST /changes/:id/effect` takes `{ "days": 30 }`; both need `policy.propose` or `policy.approve`. `GET /changes/:id` says `effect.state`: `made`, `missing`, `no_history` or `not_known`: the view looked only a short way back, and the approval will look further.

## Answering customers

1. An administrator asks for queues under **Queues for people**. The form says which text is kept from then on and for how long, and whoever has the role `privacy` decides on just those words. From then on, whatever needs a person waits in a queue.
2. Give the people who answer the role `desk`. They work in **Requests for a person**. The list looks for new ones every 30 seconds while it is open; nobody is called otherwise.
3. **Open** shows what is on record, and hides the text. **Take it** shows what was said, and silences the assistant for this customer. Nobody can take a request of their own.
4. Write in the field. The page shows by itself what the customer writes, and at each of your messages whether they have fetched it. A card number or something that looks like a password is not sent. If there is personal data in it that did not come up before, you are asked once whether it is about this customer.
5. **Look for an answer** offers approved answers and passages of public documents for the last message. Nothing is sent until you send it.
6. **Put back** lets somebody else take it, at the place it had. **End** gives the conversation back to the assistant. A note is for colleagues; the customer is given it when they ask for their data. A request holds 50 notes. Putting it back or ending it works after that too, and the page then says that your note was not kept.

If the customer waits longer than the time that is set (15 minutes at first), the request goes back into its queue. **I am still on it** starts that time anew. An action you carry out for the customer is done in your own system: nothing you write here does one. Why it is built this way: decision [0123](../decisions/0123-a-person-takes-over.md).

## A change that two people make

1. Someone asks: `POST …/changes` with a `reason`. The content is checked and stored; nothing changes.
2. Someone else looks at it under "Approvals", which shows every value that would change beside what is there now, with how many go and how many come, and approves or rejects it. A change names what it was asked for: the version it replaces, and at the platform the very tenant, so that it is not carried out on a later one with the same id.
3. It is applied, once, and only if what it replaces is still in force. Otherwise it fails and is asked for again. The console says so beforehand where who signs in, a host name or a tenant is no longer what it was asked for.

Whoever may open a change sees what it is about only if they can read the thing itself. Who may read rules sees a change of rules, who may read sign-in and hosts a change of those; the others see that there is one, its kind, who asked, why, and what became of it. The audit trail names the subject of a change, so whoever reads it (`audit.read`) also sees the host name a change was about. The same holds for each part of a bundle. Whoever may approve a kind can always see it. In a bundle, a change of agents is approved by somebody with `identity.manage`.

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

**Before you put a bundle into force**, look at `compare`. An import changes one part after the other, each through its own module. It is not one transaction. What you see when it does not come to its end:

- *A part was refused, or was changed by somebody meanwhile:* the change is `failed` with the reason. The parts before it have changed.
- *The server stopped:* the change stays `applying`. You need not wait for it: ask again. Whoever carries it out once more after 15 minutes is told that it was interrupted, and it becomes `failed`.
- In both cases the history shows the import as `started` and not as `applied`, and `compare` with the same digest shows the parts that are left.

Then do one of two things, each decided by a second person: **ask for the same digest again**, which completes it, or **roll back**, which leads to what was in force before the first try, however often it was tried. If you changed something by hand in between, rolling back undoes that too; the approval shows it. Two things never go back: a consent text that people agreed to since, and having a rule set at all. The history names them under "Left as it was".

## Erase and restore a tenant

**Erase a tenant only when every server runs this version** (WP10, with migration `0002_erasures`). A server from before does not know that a tenant is being erased, and what it still writes stays behind. That the migration has run is no sign of it: it runs before the first new server starts.

1. Export its bundle, and its ledger if it has to be kept. The bundle does not hold the pictures and scanned files that sources were read from, and the erasure removes them: take [the archive of the tenant](evidence.md#everything-of-a-tenant) first, which holds them all. It cannot be read back in.
2. Suspend it and wait 15 minutes.
3. Ask for the erasure; a second person approves; apply it. A large tenant takes a while: it is erased in short steps, and nothing can be written for it from the first of them on. If it is cut off, ask for it again.
4. To bring it back, ask for a restore from the bundle under the same id. It ends `suspended`: look at it, then set it to `active`. Issue new API keys.

What remains of an erased tenant, all of it with the platform:

- the **platform's ledger**: that the tenant was made, changed and erased, when, by whom, and why;
- the **changes that were asked for at the platform** (`policy.changes`): the reasons, who asked and who decided, and for `platform.tenant.identity` the host name or the settings of the issuer that were asked for;
- a **note of the erasure** (`control.erased`): the reason, the two people, the time and the number of the change. With it the ledger of the next tenant with this id, and of no other, may begin again;
- a **mark** in the store's own table `erasures`, which keeps out whatever still wants to write. It goes when a tenant with this id is made.

A bundle that was uploaded for a restore goes when it was used or refused, when its request has run out (14 days at most: 7 to decide, 7 to carry out), and with an erasure. Backups of the database still hold the tenant until they are replaced.

A restore that is cut off leaves the tenant `provisioning`, which serves nobody. Ask for the same restore again.

**The state of a tenant** goes from `provisioning` to `active` or `suspended`, and between these two. It never goes back to `provisioning`. `deleted` is what an erasure sets, and only an erasure goes on from there.

## Move tenants to a new version of a pack

Every server decides with the packs it has loaded itself. A server that is asked for a version it has not loaded refuses that tenant's requests with 503 and a governed message; it never serves another version in its place. So in a rolling update the order is:

1. Every server runs a release that has the version the tenants run now. Pin the tenants to it: `packIds: ["bank@1.2.0"]`. A tenant that is not pinned gets the newest version each server has, which differs while an update is rolled out.
2. Roll out the image with the new version **beside** the old one, and wait until every server runs it.
3. Look at "Releases": for each tenant it says which versions could be served to it, with its overlays and beside its other packs, and why not.
4. Move the tenants one at a time, by the pin. The change is refused when the server that answers could not serve the result.
5. Take the old version out of the image only when "Releases" shows no tenant on it.

The way back is the same way: move the tenants back first, then the image. A server from before pinned versions were known (before WP10) refuses pinned tenants in the same way, so finish that update before the first pin.

## When something went wrong

- **An action whose outcome nobody knows** ("Actions with an unknown outcome", alert `unfinishedWrites`): look in the system itself, then record what you found. The platform never sends it again. One shown as "outcome known, receipt not written yet" needs no answer: see to it that the ledger can write again, and it goes by itself.
- **A workflow waits** ("Workflows"): you see the action with the values the customer agreed to, and your answer counts for exactly that. The person the workflow is for cannot decide, and nobody decides twice. If it waits for something to happen, report it once it has: nothing checks that it did, and your name is on the record. A workflow that should not go on can be ended with a reason: it sends nothing more, and what was carried out stays. While the outcome of its action is unknown it cannot be ended: record the outcome first.
- **A request went to nobody** ("Requests for a person", "Ended", "nobody took it"): the customer was told so, and that nothing was done. More people, or a longer time under "Queues for people", prevents the next one.
- **A damaged ledger**: the tenant's recorded operations are refused. The operator's console shows the damage. Restore a backup that verifies, or let two people decide to go on with the damage on record (decision [0059](../decisions/0059-recovery-of-a-damaged-ledger.md)).
- **A recovery is refused again and again as "not the one that was decided on", or one server goes on refusing a ledger that the others write**: the servers remember different ends of it. Look at the damage several times and write down what each answer says, above all records that are lost: a server that remembers more than is stored is evidence. If the records are in a backup, restore it. If not, restart the servers that refuse, one at a time; a restarted one knows only what is stored. When all of them show the same damage, or none, ask for the recovery once more if it is still needed.
- **Stop everything for a tenant**: the switch on "Overview". One person may. `safe` keeps answers without models and writes, `stopped` refuses every message.
- **Nobody of a tenant can sign in**: two of the operator's people set its issuer.
- **A tenant's packs cannot be served**: "Packs" in its console and "Releases" in the operator's say why, also when a stored overlay is damaged. Move it to a version that fits, or let it approve another overlay.
- **An emergency**: a break-glass grant stands in for the second person for a rule set, and waits for a review afterwards.

## Not here

- **Complaints**: a pack can have an action that takes one to the tenant's own system. The platform keeps no register of them, so there is nothing to show.
- **Guardrails**: the guards are built in and have no settings. What they did is in the trace of a conversation.

## Known limits

- No pack sets the retention rule `cases`. Without it, what a list shows of a request for a person stays after its text was removed.
- A message that policy sent to a person counts as handed over in the figures also when no request could be kept for it.
- Everybody who may answer customers sees every queue. The queues are written as JSON.
- Signing out here does not sign out at the identity provider.
- A token that was stolen from a script of staff works until it expires; shut the person out under "Roles" to end it at once.
- Retention and models change for new data at once; data over the new limit goes with the next round of the worker.
- An import is not one transaction: see [above](#export-import-roll-back) for what to do with one that stopped half way.
- The name of an issuer has no proof of ownership (0058).
- The Arabic texts were not reviewed by a native speaker, and the console was not tried with a screen reader.
