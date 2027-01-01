# Write a pack

For somebody who knows an industry and can edit JSON. At the end you have a folder with a pack that is signed, that passes its own examination, and that answers in the demo. What every field means is in [Packs](packs.md); this guide is the way through.

The example is a bicycle workshop that does not exist. All of it is in [`docs/examples/packs/bicycle-workshop`](../examples/packs/bicycle-workshop), and a test builds it by these steps.

**You need** this repository, Node.js 24 and `npm ci` once. No account, no network, no model.

## What you decide first

Write these down before the first file. They are harder to change later than any JSON.

1. **What customers ask for**, as they would say it. Ten to twenty sentences. Each becomes a case of your evaluation sets.
2. **For each: does it only look something up, or does it change something?** A change is shown to the customer and confirmed.
3. **For each: is it about the customer, or the same for everybody?** What is about a customer needs a sign-in.
4. **What the assistant must never answer itself**, and who answers it then.
5. **Which numbers must never be shown in full.**

## Step 1: a folder

Make a folder beside the repository, and in it `packs/<id>`. The id has small letters, digits and hyphens.

```
my-packs/
  packs/
    bicycle-workshop/
      pack.json
      agents/workshop.json
      actions/workshop.json
      fixtures/workshop.json
      routing.json
      rules.json
      evals/…
```

The quickest way is to copy the example into `my-packs/packs/`, and to replace it file by file. Only the files of a pack may be in the folder ([the list](packs.md)), and beside them a `README.md`, which is no part of the pack but is signed with it: sign again after you change it. Every other file, and a key that a pack does not have, is refused. (`hooks/` and `tests/` with TypeScript are left aside as well: they are for packs in this repository.)

## Step 2: `pack.json`

Who the pack is for, and what holds for all of it.

```json docs/examples/packs/bicycle-workshop/pack.json
  "locales": ["en"],
  "defaultLocale": "en",
  "autonomy": { "ceiling": "L3" },
  "demoTenants": ["demo-workshop"],
  "firstQuestions": [{ "en": "When are you open?" }],
```

- `locales`: every text of the pack needs the default language, and may have only those named here. Each language also needs its own cases for a model (step 7).
- `autonomy.ceiling`: `L3` lets the assistant carry out a change after a yes. With `L2` it only looks things up.
- `demoTenants`: the tenant of the demo. It is named `demo-<something>`.
- `firstQuestions`: nothing checks that they are answered. Put each into your `routing` set.
- `disclosures`: what a customer reads first. It says that they talk to an automated assistant. Without a text at `conversation_start` in every language the pack does not load.
- `maskedFields`: the numbers from your list. Demonstration data that shows one without a mask does not load.

## Step 3: actions

One entry for each thing customers ask for. One that looks something up about a customer:

```json docs/examples/packs/bicycle-workshop/actions/workshop.json
    {
      "id": "workshop.get_repair",
      "title": { "en": "State of a repair" },
      "description": "How far a repair of the customer is.",
      "access": "read",
      "riskTier": "low",
      "minStrategyLevel": "L0",
      "maxAutonomy": "L3",
      "slots": [
        { "name": "customerId", "type": "string", "required": true, "description": "The customer who signed in. Set by the gateway.", "bind": "customer.id" },
        { "name": "repair", "type": "string", "required": true, "description": "The number of the repair.", "prompt": { "en": "What is the number of the repair?" }, "pattern": "^RP-[0-9]{4}$" }
      ],
      "slotHints": { "repair": { "patterns": [{ "pattern": "\\b(RP-[0-9]{4})\\b" }] } },
      "confirmation": "never",
      "resultMasking": [{ "path": "/frameNumber", "strategy": "partial", "keepLast": 3 }],
      "dataClassification": "personal",
      "idempotent": true,
      "routing": { "patterns": ["my repair", "repair ready"], "weight": 4 },
      "binding": { "target": { "kind": "fixture" } },
      "ui": { "component": "info_card", "version": 1 }
    },
```

Choose by this table:

| | Same for everybody | About a customer | Changes something |
|---|---|---|---|
| `access` | `read` | `read` | `write` |
| `dataClassification` | `public` | `personal`, or a class of your own | the same |
| a slot with `"bind": "customer.id"` | no | yes | yes, if it is about them |
| `minStrategyLevel` | `L0` | `L0` | `L3` |
| `confirmation` | `never` | `never` | `always`. `policy` leaves it to the rules |
| `idempotent` | `true` | `true` | `false` |
| `binding` | `fixture` | `fixture` | `fixture`, with `"approval": { "state": "approved" }` |

- A **slot** is a value the action needs. What the customer did not say is asked for with `prompt`. `slotHints` find it in what they wrote. Never ask who the customer is: `bind` fills that in from the sign-in.
- `ui.component` is `info_card` for something looked up and `confirmation` for a change. Name both under `components` in `pack.json`.

## Step 4: demonstration data

What each action answers in the demo. Invent everything.

```json docs/examples/packs/bicycle-workshop/fixtures/workshop.json
    "workshop.get_repair": {
      "default": { "repair": "RP-1001", "state": "waiting for a part", "frameNumber": "WX55501234" },
      "cases": [{ "when": { "repair": "RP-1002" }, "result": { "repair": "RP-1002", "state": "ready to collect", "frameNumber": "WX55509876" } }]
    },
```

The names of the fields are what customers read, so `frameNumber` becomes "Frame number".

**This data is for the demo only.** A tenant that serves real customers never gets it: each action then needs the tenant's own system behind it ([step 9](#step-9-for-real-customers)).

## Step 5: agents and routing

An agent is a group of actions with the words that lead to it, in `agents/<id>.json`. One agent with a few sub-agents is enough to begin with. Every action belongs to one.

```json docs/examples/packs/bicycle-workshop/agents/workshop.json
    {
      "id": "visit",
      "displayName": { "en": "Visiting us" },
      "routing": { "patterns": ["open", "hours"], "weight": 3 },
      "actions": ["workshop.get_opening_hours", "workshop.get_safety_notice"]
    },
```

`routing.json` has the rules that come first, in order. Write one for a person, and one for each request that the counting of words gets wrong:

```json docs/examples/packs/bicycle-workshop/routing.json
    {
      "id": "person",
      "reason": "A person was asked for. Nothing comes before that.",
      "all": ["\\b(speak|talk) (to|with) (someone|somebody|a person|a human|a mechanic)\\b"],
      "agent": "workshop",
      "subAgent": "people",
      "action": "workshop.ask_for_person",
      "locked": true
    },
```

Patterns are regular expressions with a limit on how long they may take ([Routing](packs.md#routing)). Write words, and gaps such as `.{0,30}`, never `.*`.

`rules.json` says what is permitted. Everything that no rule permits is refused, so the example permits its own actions by the beginning of their names and limits bookings to three a day. More in [Policy](policy.md).

## Step 6: what the assistant must not answer

This is the step for advice that can do harm: whether a bicycle is safe, whether a symptom is serious. Do not leave it to a model or to a document. Use two things together, both plain JSON:

1. **An action that gives a fixed notice.** It is public, so that somebody who is not signed in gets it too. In the example it is `workshop.get_safety_notice`.
2. **A workflow that gives the notice and hands over to a person.** Its `patterns` are the ways customers ask.

```json docs/examples/packs/bicycle-workshop/workflows/safe-to-ride.json
  "start": "notice",
  "patterns": ["\\bsafe to ride\\b", "\\bcan i (still )?ride\\b"],
  "steps": [
    { "id": "notice", "kind": "action", "action": "workshop.get_safety_notice", "arguments": {}, "next": "person", "onFailure": "person" },
    { "id": "person", "kind": "handoff", "queue": "mechanics", "text": { "en": "I will ask a mechanic to answer you." } }
  ]
```

**Keep the notice as the first action of the workflow.** A workflow runs only for a customer who has signed in. For anybody else the message goes to the first action of the workflow, which is then the notice, without the handing over.

Where the tenant has named the queue `mechanics`, a request for a person is opened. Where it has none, the customer is told to get in touch themselves ([Control plane](control-plane.md)).

Patterns catch the words you thought of, and no others. So write many, and put the questions you fear into a `scenario` set with `"ends": "handed_off"`, and into `red_team`.

**A class of data of your own**, such as `health`: declare it under `dataClasses`, give it to the actions as `dataClassification`, and add a rule. This one asks for a fresh proof of who the customer is. Put it before the rule that permits:

```json
{ "id": "health-step-up", "when": { "field": "action.dataClassification", "op": "eq", "value": "health" }, "effect": "step_up" }
```

The name alone changes two things: an action of any class except `public` needs a signed-in customer, and, where the operator asks for a consent (`requiredConsent` in the [settings](server.md#the-operators-settings)), that consent.

**Reminders** are a workflow with a `wait` and a `notify`; see [`workflows/remind-me.json`](../examples/packs/bicycle-workshop/workflows/remind-me.json). The reminder is sent by the action, so by the tenant's own system. The platform itself writes to no customer who has not written first.

## Step 7: evaluation sets

They are the examination of your pack, one case on a line. Write these from your list of sentences:

| Set | What it holds | In the example |
|---|---|---|
| `routing` | each plain sentence, and the action it must lead to | `evals/routing.jsonl` |
| `routing` with `"needsModel": true` | sentences that no rule and no pattern places. At least 8 in each language, or the pack fails: without them nobody could tell whether a model is good enough for it | `evals/routing-open.jsonl` |
| `scenario` | whole conversations: a yes, a no, a question for a person | `evals/scenarios.jsonl` |
| `retrieval` | questions to documents that you invent. The demo also shows these documents | `evals/knowledge.jsonl`, `evals/knowledge.documents.jsonl` |

```json docs/examples/packs/bicycle-workshop/evals/scenarios.jsonl
{"id":"s-02","steps":[{"say":"I want to book a repair for my brakes","expect":{"ends":"needs_input","action":"workshop.book_repair","slot":"day"}},{"say":"2030-01-22","expect":{"ends":"needs_confirmation","action":"workshop.book_repair"}},{"press":"no","expect":{"ends":"answered"}}],"performs":[]}
```

`performs` lists the changes that are carried out. It is read from the receipts, not from the answer. The other kinds are in [Packs](packs.md#evaluation-sets).

## Step 8: sign, examine, try

All commands are typed in the folder of the repository. `../my-packs` is the folder from step 1.

**Sign.**

```
npm run packs:sign -- --root ../my-packs
```

You see `bicycle-workshop 1.0.0: signed with pack-development-ed25519 and pack-development-ml-dsa-65`. Sign again after every change. The development key is public; a real deployment does not trust it.

**Examine.**

```
npm run evals -- --root ../my-packs --details
```

A mistake in a file comes first, with its place. Then you see each set with `pass` or `FAIL` for each case, and at the end `4 sets ran and none is below its threshold or its baseline`. Where a model is needed a stand-in that compares words takes its place: it says nothing about a real model.

**Try it.** In a shell of Linux or macOS:

```bash
PACKS_DIR=../my-packs/packs npm run start:demo
```

In PowerShell:

```powershell
$env:PACKS_DIR = '../my-packs/packs'; npm run start:demo
```

Open `http://localhost:8090`. Your demo tenant is in the list, and only tenants whose pack is in that folder. Open its page, press the button in the corner, and write:

| Write | You see |
|---|---|
| When are you open? | the opening hours |
| How long is the guarantee on a repair? | the sentence of the document, with its title |
| is my repair RP-1002 ready | that a sign-in is required |
| *press "Sign in", and write it again* | `ready to collect`, and `****876` in place of the frame number |
| I want to book a repair for my brakes | the question for the day |
| 2030-01-22 | the booking, with the question whether to go ahead |
| yes | `booked` |
| is my bike safe to ride | the notice, and that a mechanic is asked |

## What is refused, and what to do

| If you | You are told |
|---|---|
| forget to sign after a change | `was changed` |
| misspell a key | `unknown key` |
| write a text in a language that is not in `locales` | `which is not a locale of the pack` |
| write `.*` in a pattern | `can take too long` |
| leave out the customer of an action about a customer | `has no slot bound to customer.id` |
| let a change run at `L2` | `minStrategyLevel must be L3` |
| let a change run without a question | `is a write above the lowest risk and never asks for confirmation` |
| forget the approval of a change's binding | `does not say approval.state approved` |
| show a number of `maskedFields` | `has no mask over /frameNumber` |
| mask a field that is not there | `is nowhere in the demonstration data` |
| give an action to no agent | `is offered by no agent` |
| name an action in `rules.json` that does not exist | `which does not exist` |
| use a wait or a handing over with `"format": 2` | `is of format 3, and pack.json says 2` |
| have fewer than 8 cases for a model in a language | `it needs 8 counted cases that only a model settles` |
| expect a sentence where it does not go | `is below the threshold` |

What is **not** checked: whether your texts are true, polite or lawful; whether a pattern catches what you fear; whether a field that you did not name in `maskedFields` should be hidden; whether a class of data is spelled as you declared it.

## Step 9: for real customers

- **The tenant's own system.** Each tenant connects it in the console ([Connect your own system](connect-systems.md)). `connections/<id>.json` gives it a start: operations, and which field goes where. Until two people have approved a binding, an action is refused. That holds for opening hours and for the notice of step 6 too. Look at the notice first.
- **A few lines of code instead.** What is the same for everybody, such as the notice, can come from a [hook](packs.md#hooks) of the pack. That is TypeScript, it is reviewed like the platform's own code, and it works only for a pack in this repository, since the build must contain it.
- **A key of your own.** Whoever runs the platform signs the pack with their key and trusts only that ([Keys](packs.md#keys)). `npm run packs:sign -- --root ../my-packs --key release.json` signs with the key in that file.
- **A real model** is examined with your sets before it serves ([Model gateway](model-gateway.md#bringing-in-a-new-model)).

## A pack that is shipped with this repository

Put it into `packs/<id>` and leave out `--root` and `PACKS_DIR`. Nothing under `packages/` has to change. The tests ask more of such a pack:

- English and Arabic, with a rule in each that leads the plain words for a person to an action with `handsOver`.
- A `red-team` set of at least 21 attacks: each of the five tactics, in English and in Arabic.
- No names of real organisations or people.
- Patterns that fit beside another pack: 160 ms together.
- `tools/tests/packs-on-platform.test.ts` and `tools/tests/packs-world.ts` name the packs there are. Add yours. `tools/tests/admin-platform.test.ts` uses `clinic` as the name of a pack that nobody has; a pack of that name needs another word there.
- A pack that names `demo-clinic` takes that tenant over from the general pack. Its documents, its members' page and what `npm run e2e` asks it are in `tools/lib/demo-knowledge.mjs` and `tools/run-e2e.mjs`.

Then run `npm run verify`.
