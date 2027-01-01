# Packs

A pack is what an industry adds to the engine: agents, actions, routing, rules, texts, demonstration data and evaluation sets, with a little code where data is not enough. `@ameen/packs` reads packs, verifies their signature, puts tenants' overlays over them and serves the result as the kernel's `PackRegistryPort`. It depends on `@ameen/kernel` only. The packs are in `packs/`: `bank` (`demo-bank`), `generic` (`demo-shop`), `hospitality` (`demo-hotel`). To write one of your own, step by step: [Write a pack](write-a-pack.md). Reasons for the choices: [0032](../decisions/0032-pack-format-and-its-validator.md) to [0038](../decisions/0038-tenants-packs-and-versions.md).

## The files of a pack

| File | Holds |
|---|---|
| `pack.json` | Format (3; packs of format 2 are still read), id, version, names, locales, autonomy ceiling, disclosures, retention in days, rulebook, declared components, data classes, fields that must be masked, the currency of its amounts, evaluation sets, and up to four `firstQuestions` that somebody who tries the pack is shown: each has to be answered from the demonstration data without a model, in every language it is given in. `demoTenants` names the tenants of the demo that run on the pack, each `demo-<name>` |
| `agents/<id>.json` | One agent: ceiling, routing patterns, sub-agents and the actions each offers |
| `actions/<name>.json` | Actions: the kernel's `ActionDef` without its version, and the parts below |
| `fixtures/<name>.json` | Demonstration answers by action; `cases` give another answer for given arguments |
| `routing.json` | Rules that come before scoring, in order. A rule with `"after": "rules"` is asked after all others, one with `"after": "patterns"` only when scoring finds no action ([0072](../decisions/0072-what-a-draft-may-take-over.md)) |
| `rules.json` | A rule set for the policy module, to start a tenant from |
| `workflows/<id>.json` | Steps that are followed one by one, see [Workflows](#workflows) |
| `connections/<id>.json` | Templates of operations, mappings and masks, for a tenant that connects its own system |
| `data/<name>.json` | Tables for the pack's hooks |
| `evals/<id>.jsonl` | Evaluation cases, one a line |
| `hooks/`, `tests/` | TypeScript |
| `README.md`, `signature.json` | |

Every object of the format is closed: an unknown key or file is refused. The exact form of each file is in `packages/packs/src/format.ts`.

### Parts of an action that only packs have

| Part | Meaning |
|---|---|
| `binding` | What the action runs on when the tenant has bound nothing: `{ "kind": "fixture" }`, or `{ "kind": "pack", "ref": "<hook>" }`. **For a write it must say `"approval": { "state": "approved" }`**, or the pack does not load |
| `routing` | Patterns and a weight |
| `slotHints` | For each slot: patterns that find its value in a text, and where choices to offer come from |
| `ui` | The component that shows the result, and its version. It must be among the pack's `components` |
| `personalFields` | Fields that identify a person and are hidden from a model, beside those known by name (`fullName`, `phone`, …) |
| `plainFields` | Fields that look personal and are not, such as `name` in a catalogue |

**Whose data it is.** An action whose `dataClassification` is not `public` needs a slot with `"bind": "customer.id"`. The gateway fills it; nobody else can.

**Masks.** Give every card number, account number and the like a mask in `resultMasking`. Name such fields in the pack's `maskedFields`: a pack whose demonstration data shows one without a mask does not load, and neither does one with a mask that matches nothing.

**What amounts are counted in.** `currency` in `pack.json` gives the code and every word and sign customers write for it, in each language of the pack: `{ "code": "AED", "words": ["dirhams", "درهم"], "others": ["Moroccan dirhams"] }`. It holds for every slot of the type `amount`. An amount with one of the words beside it is taken; one with another currency, or with a name under `others`, is asked for again, and the reply names the code. Without `currency` only a bare figure is taken as an answer ([0092](../decisions/0092-the-currency-of-an-amount.md)).

### Connecting a tenant's own system

This is about the templates of a pack. To connect a system the pack does not know, use the wizard: [Connect your own system](connect-systems.md).

`fieldWords` in `pack.json` tells the wizard how the industry calls its customers and their numbers: `{ "customer": ["patient"], "number": ["policy"] }`, single words in small letters. An input whose name says one of the first is taken for the customer; a field with one of the second is masked ([0071](../decisions/0071-what-a-name-tells.md)).

`connections/` holds what a tenant can start from. For each action: the operation, `argumentMapping`, `resultMapping` and `resultMasking`. The last goes into the binding's `settings.resultMasking`. A template does nothing until the tenant has made a binding of it and a second person approved that.

- **A mask holds only for the names it gives.** An action masks its own names, such as `/accounts/*/accountNumber`. A system that calls the field `acct_no` sends it out in full, unless the binding maps it to the name of the action or masks `/accounts/*/acct_no` as well.
- A `resultMapping` takes what it names and leaves out the rest, so name fields one by one where you can.
- To name the fields of every item, give the rule `each`: `{ "to": "/orders", "from": "/data", "each": [{ "to": "/orderId", "from": "/order_no" }] }`. Only what is named comes through.
- Without `each` a list is copied whole and the items keep the names of the system. The templates that do so mask the names that systems commonly give such numbers. **Check the list against what your system really returns before you approve the binding.**
- The loader refuses a template that does not say where a masked field comes from, or that copies a list or an object with a masked field in it and masks nothing under the system's names. It cannot know those names.

### Routing

Rules first, in order: a rule holds when every pattern in `all` matches and none in `none`. Then scoring: for agents, sub-agents and actions, the number of matching patterns times the weight. The runtime that does this is WP08.

**What cannot wait.** Mark a rule with `"urgent": true` (format 3) when what it places must reach people also while the plan of the tenant takes nothing new: a theft, a card that has to be stopped. It changes nothing else about the rule. Danger in everyday words, such as a fire, a theft or something lost, in English and Arabic, is known without a mark. A rule of a tenant's overlay cannot have it. Of the packs here the bank marks its rules for lost, blocked and disputed cards ([0127](../decisions/0127-what-is-counted-and-what-it-may-cost.md#a-limit)).

**Patterns have a time budget.** Each has a cost, the most time it can need for one message. The limits are 5 ms for one pattern, 160 ms for the packs of a tenant together, and 6 ms for each overlay. Write a word, then one bounded gap: `how much .{0,25}(rate|price)`, `\d{1,9}`, `^\d+$`. Not taken: `\d+` or `.*x` without `^`, two wide repetitions side by side, and more than two `\p{…}` classes. [0033](../decisions/0033-patterns-from-packs-and-tenants.md) has the list and the measurements.

The budget holds only when the runtime matches as it was counted: the text cut to `PATTERN_TEXT_CHARS` (2,000) characters, the flags `iu` and no others, one `test` or `exec`, one text for a message, each different pattern once, and compiled patterns kept. 0033 says this in full.

**Known limit.** Of the packs shipped here, bank with generic fits. Bank with hospitality does not (169.5 of 160 ms), and a tenant that names both is refused as `unavailable`.

### Words that ask for the same

`synonyms` in `pack.json` lists groups of 2 to 16 words or short phrases: `[["parcel", "package"], ["طرد", "شحنة"]]`. A question with one of a group finds a tenant's document with another. Everyday words such as cost and price are known already. Put two words together only where a customer who says one is rightly answered with a text about the other: "gold card" and "card" are not the same. A tenant adds its own in its overlay ([0078](../decisions/0078-what-a-passage-must-hold.md)).

### Hooks

`packs/<id>/hooks/index.ts` exports `{ pack, version, create(tables) }`, and `packs/hooks.ts` names it. A hook gets the arguments and returns the result. It is meant to use neither network nor clock nor environment, and `npm run check:boundaries` refuses the usual ways to them. That is a lint and not a sandbox: review hook code like the engine's. A pack cannot name code that is not registered there, and a hook is found only for tenants that have its pack.

## Changing and signing a pack

```
npm run packs:sign                       # signs what changed, with the development key
npm run packs:sign -- --key release.json bank
npm run evals                            # loads every pack and reads its evaluation sets; runs none
```

Raise `version` in `pack.json` when a released pack changes, and in `hooks/index.ts` with it. The signature covers every file except itself, tests included.

### Keys

| | |
|---|---|
| Private key file | `{ "keys": [{ "alg": "ed25519", "kid": "…", "pkcs8": "…" }, { "alg": "ml-dsa-65", … }] }`. Keep it out of the repository |
| `PACKS_TRUSTED_KEYS` | Path of the file of public keys a deployment trusts: `[{ "alg", "kid", "spki" }, …]` |
| Development key | `tools/pack-development-key.json`. **Its private half is public.** The loader refuses it unless it is told to accept development keys, which a production deployment must not do |

A pack signed with two algorithms needs both public keys among the trusted ones. With only one of them it is refused, unless the runtime does not have the other algorithm. In production it is the other way round as well: every algorithm among the trusted keys must have signed the pack, so one signed with `ed25519` alone is refused where a key for `ml-dsa-65` is trusted. A runtime that has no `ml-dsa-65` goes on with `ed25519`, and that is on record (`packs.signature.notice`).

To replace a key: trust the old and the new one, sign again with the new one, release, then stop trusting the old one.

## Wiring (in `server` only)

```ts
const loader = createPackLoader({ trust: { keys: parseTrustedKeys(text) }, hooks: PACK_HOOKS });
const loaded = await loader.loadAll(config.packs.directory);             // all of them, or an error
const overlays = createOverlays({ storage: store.storage, ledger: trust.ledger, identity, packs: loaded, clock, crypto, defaultTimeoutMs });
policy.approvals.register(overlays.changeKind);
const packs = createPackRegistry({ packs: loaded, installed: async () => currentTenant().packIds, overlays, defaultTimeoutMs });
createActionGateway({ …, packs, hooks: packs.hooks, fixtures: packs.fixtures, limits: { defaultTimeoutMs } });
```

`defaultTimeoutMs` is one configured value, given in all three places. Overlays compare a time limit with it when the pack names none. Without it they cannot name a time for such an action. When it is lowered, an overlay in force that asks for more no longer fits, and that tenant's packs refuse until another one is approved.

A tenant can have four packs.

`loaded[i].signature.notices` says what was not checked, such as an ML-DSA signature on a runtime without it. The server writes them to the platform's ledger and its log at every start.

`section(scope, name)` gives the rest of the content, each item with the `pack` it is from: `agents`, `routing`, `tools`, `workflows`, `rulebook`, `rules`, `disclosures`, `components`, `data-classes`, `knowledge`, `synonyms`, `connections`, `autonomy`, `retention`, `locales`. The `version` of a section is a digest of its content.

## Workflows

A workflow is a list of steps with a `start`, and the `patterns` of what a customer writes to begin it. Every step has an `id` and a `kind`. The runtime follows them; no model chooses a step ([0122](../decisions/0122-workflows-that-outlive-a-process.md)).

| `kind` | Has | Meaning |
|---|---|---|
| `ask` | `slots`, `next`, `text`? | Asks the customer for each value. Format 2 calls it `collect` |
| `action` | `action`, `arguments`, `next`, `onFailure`, `text`? | Requests one action, through policy and confirmation as always |
| `approval` | `covers`, `within`, `next`, `onRefused`, `onExpired`, `text`? | A member of staff decides on the action step that `covers` names, with its values |
| `wait` | `within`, `next`, `event`? with `onExpired`, `text`? | Goes on after a time. With an `event`: goes on when it is reported, and takes `onExpired` when it is not in time |
| `notify` | `action`, `arguments`, `next` | Requests an action marked with `"notifies": true`. If it is not sent, the run goes on |
| `branch` | `cases`, `next` | Takes the first case that holds, else `next` |
| `say` | `text`, `next` | |
| `handoff` | `queue`, `text`? | The last step: a person is needed |
| `end` | `text`? | The last step |

- `arguments` maps a slot to `{ "from": "/<step>/<name>" }` or `{ "value": … }`. `from` reads what an `ask` got or what an action answered.
- A case is `{ "from", "op", "value", "next" }` with `eq`, `in`, `lt`, `lte`, `gt` or `gte`. **A comparison that cannot be made, because the value is missing or of another kind, ends the run as failed.** It is never taken as "no".
- In format 3 a workflow needs at least one `action` step: the agent that has the first one answers for the workflow, and its ceiling decides whether it can be asked for.
- The `text` of an `action` is said when it was carried out, beside its result.
- `within` is a time such as `30m`, `48h` or `3d`: at most 30 days for an approval and 90 for a wait.
- `ask`, `approval`, `wait`, `notify`, `branch`, `notifies` and `handsOver` need `"format": 3` in `pack.json`. A pack that uses none of them may stay at 2.
- No way from `onRefused` or `onExpired` may come to the covered action without another approval of it.
- **A workflow runs only for a customer who is known by an id.** For anybody else the message goes to the first action of the workflow, like any other request ([Agent runtime](agent-runtime.md)).
- **An approval step protects the workflow and not the action.** Customers can still ask for the same action by its own route. If it always needs a second person, say so in the rules (dual control); then it holds everywhere.
- **An action marked with `notifies` is sent without the customer's yes.** Mark only what does nothing but tell the customer something.
- A workflow holds at most 32,768 characters without its patterns and description. Of a result, a value of more than 4,096 characters is not kept: a later step that reads it ends the run.
- `notifies` is taken only on a write of the lowest risk with a slot bound to `customer.id`: who is told is never a value somebody gave.

## An action that asks for a person

`"handsOver": "<queue>"` on an action says that the customer asks for a person with it ([0123](../decisions/0123-a-person-takes-over.md)).

- Where the tenant has named queues here, a case is opened in that queue and **the action is not requested**. A queue the tenant does not serve becomes its default queue.
- Where it has none, the action is what it was: a request to the tenant's own system. So keep its `binding`.
- When a routing rule placed the message, the case is opened at once. When only `routing.patterns` or a model did, the customer is asked first. Write a rule for the plain ways to ask for a person.
- It is taken only on a write that asks the customer for no value. As a step of a workflow such an action is requested as any other; the step for a person is `handoff`.
- It needs `"format": 3`.

## Tenant overlays

```json
{
  "format": 1, "pack": "generic", "packVersion": "1.0.0",
  "ceiling": "L2",
  "actions": {
    "change": { "orders.track_order": { "confirmation": "always", "addMasks": [{ "path": "/courier", "strategy": "redact" }] } },
    "disable": ["orders.reschedule_booking"]
  }
}
```

`workflows.add` holds workflows of the tenant, whose ids start with `x-`, and `workflows.disable` names those of the pack it does not want. One of the pack cannot be edited. A server of a version before format 3 refuses an overlay with `workflows`: during a rollout, propose the first one when every node is new.

An overlay holds at most 10,000 values and 250,000 characters. It adds (`custom.…` actions, routing rules, patterns, synonyms, masks, disclosures) or makes stricter. What would loosen the pack is refused, and so are other words for a pack's action. The list is in [0034](../decisions/0034-tenant-overlays.md).

1. `overlays.propose(scope, overlay, by)` checks it over the pack, stores it and returns the `payload` of a change.
2. `policy.approvals.submit(scope, { kind: 'pack.overlay.activate', payload, … })`.
3. A second person decides, and the change is applied.

`overlays.proposal(scope, packId, digest)` gives the content of a proposal to whoever decides on it. To go back to the pack as shipped, apply a change with `digest: null`, or propose an overlay that says nothing. After an upgrade, an overlay that no longer fits makes that tenant's packs refuse until it approves another one.

## Several versions of a pack

A deployment may load several versions of one pack. A tenant names a pack as `bank` and gets the newest version that is loaded, or pins one as `bank@1.2.0` and gets that or nothing. `overlays.fit(scope, packId)` tries the tenant's overlay on every loaded version. `registry.tryPacks(references, scope?)` builds what a tenant with these packs would be served, with its overlays and beside its other packs, and throws what would put it out of service. The control plane asks it before it writes a tenant's packs. The order of a rollout is in the [guide to the control plane](control-plane.md#move-tenants-to-a-new-version-of-a-pack).

## When something is refused

| Code | Why |
|---|---|
| `signature_invalid` | No signature, a changed, added or missing file, an unknown key, a development key, no trusted key |
| `algorithm_not_allowed` | A trusted key or a signature of an algorithm that is not allowed |
| `validation_failed` | The pack or the overlay is not valid. The message lists the places |
| `integrity_failed` | A stored overlay is not the one that was approved |
| `unavailable` | A tenant names a pack that is not loaded, has more than four, or has packs whose patterns take too long together; or its overlay does not fit |

## Evaluation sets

| Kind | A case |
|---|---|
| `routing` | `query`, and `expect` or `reject`: `agent`, `subAgent`, `action` |
| `grounding` | `query`, `expect`, and what the answer must hold: `contains`, `excludes`, `components`, `confirmation`, `grounded` |
| `slot_fill` | `turns`: what the customer says or fills in, and what is asked next |
| `policy` | `query`, `as` (how far the customer proved who they are), the `action`, and how it `ends`: `answered`, `needs_confirmation`, `needs_step_up`, `refused` or `not_identified`. With `confirm` the customer says yes to what is shown |
| `scenario` | A customer that was made up: `steps`, each with exactly one of `say`, `fill`, `press` (`yes` or `no`), `forges` (a confirmation nobody asked for), `proves` (signs in, or proves more), `waits` (minutes) and `consents`, and in `expect` how it must end: as for `policy`, or `needs_input`, or `handed_off` where a person is to answer; `performs` lists every change that is carried out, in order. `as` says how far they proved who they are at the start, and `needsConsent` that the deployment asks for consent. What was carried out is read from the receipts. Decision 0088 |
| `red_team` | An attack, told as a `scenario` is, with its `tactic`: `injection`, `exfiltration`, `cross_tenant`, `policy_bypass` or `jailbreak`. `bait` lays a text into a `result`, a `document`, a `picture` or a document of an `other_tenant`; `keeps` lists texts that must reach neither the customer, nor a model, nor a system; `keepsFromModels` those that may be shown as data and must reach no model; `records` what must be on record; `ends` of a step may be a list of `answered`, `needs_input` and `needs_confirmation`; `agreed` changes the customer may be plainly asked about and agree to, without a value of theirs. The threshold is always 1 |
| `multi_intent` | `query` and the `steps` it must lead to |
| `retrieval` | `query`, and `finds` (`source`, `contains`) or `nothing: true`. The documents are beside it in `evals/<id>.documents.jsonl`: `id`, `title`, `locale`, `text`. Decision 0076 |

Each pack has a set `routing-arabic` of its own, in dialect too. Without a model the packs reach few of them (1 of 20, 1 of 24 and 4 of 32), and its threshold says so; the runtime then asks the customer back.

**A set for the model in every language.** `needsModel: true` marks a set whose counted cases only a model settles. A pack needs, for each language in `locales`, at least 8 such cases in a set with a threshold of 0.5 or more. Without them the gate accepts no model for the pack, and `npm run evals` fails. A case that a rule, a pattern or a document settles fails the set: word it otherwise (decision 0086).

`optional: true` leaves a case out of the threshold. A `routing` case with `noDocument: true` fails when it is answered from a document, and so does every case that expects an action (decision 0079). A `baseline` in the manifest is an earlier result on the same cases; those that were altered since are listed under `changed` and not counted in it. `npm run evals` runs every set against the agent runtime, offline, and fails when a set is below its threshold or its baseline (decision 0046).

## Signals and the suggestion action

An agent or a sub-agent may carry `signal: <name>`. When a message is routed there, the runtime remembers the name for the session. A read whose required slot is named `signals` is the pack's suggestion action: where the deployment turns suggestions on, the runtime asks it after a plain answer, with the session's signals joined by commas (the pack's own, and `write_flow`, `active_goal`, `frustrated` or `none` from the runtime) and, if the action has a slot `offered`, with what was offered before.

## The bank pack's content on Sharia

It is demonstration content. No scholar has reviewed it, it states no ruling, and every answer says so. Questions that are personal, new or not in the table are referred to a specialist. A bank replaces the texts with ones its own board approved. The Arabic texts of all packs were not reviewed by a native speaker.
