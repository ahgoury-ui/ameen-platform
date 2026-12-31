# Agent runtime

`@ameen/agent-runtime` conducts a turn: one message of a customer in, one governed answer out. It decides where the message goes, asks for what is missing, requests actions through the action gateway, and checks what it says. It holds no industry knowledge; that comes from the tenant's packs. Decisions 0039 to 0048 give the reasons.

## Using it

```ts
const runtime = createAgentRuntime({ storage, ledger, packs, actions, platformMode, model, consent, tenant, customerName, timeZone });
const response = await runtime.run(scope, request);          // TurnRunnerPort
for await (const event of runtime.stream(scope, request)) …  // status, text, ui, done
```

Only the server constructs the things it is given. `storage`, `ledger`, `packs`, `actions` and `platformMode` are required; without `platformMode` the runtime is not built. Without `model` everything is routed by rules and answered from templates.

| Option | What it is for |
|---|---|
| `platformMode` | **Required.** The kill switch of the whole deployment: a function that gives `normal`, `safe` or `stopped`, asked before every step. If it throws or gives anything else, the mode is `stopped` |
| `tenant` | Loads the tenant when the call is not inside `withTenant` |
| `timeZone` | The tenant's time zone as an IANA name. Wall-clock times a customer gives are times in it. Without it only a moment that states its own offset is taken |
| `customerName` | The customer's verified full name, for anonymisation in model calls. Never free text. If it fails, no model is called in that turn |
| `wording` | `template` (default): answers are built from results. `model`: a model words them and the wording is checked |
| `requiredConsent` | Purposes a customer must have consented to before an action on data that is not public |
| `suggestions` | After a plain answer, ask the pack's suggestion action |
| `limits` | Times and bounds, see `DEFAULT_LIMITS`. `lookupMs` (24 hours) is how long after a turn began the gateway is trusted to still hold the record of its requests; it must not be longer than the gateway's `requestRetentionMs` (7 days) |

## Documents

With a `knowledge` port an approved answer is given before anything else. What rules and patterns place at an action goes there. Any other question goes to the tenant's documents before an action is guessed or the customer is asked which one is meant. Requests, reports, complaints and questions about what is the customer's own never do (decision [0079](../decisions/0079-what-may-go-to-documents.md)). The answer cites the passage. With `wording: 'model'` the model only chooses which of the passages found is told; the passage itself is sent, whole, as what its document says (decision [0077](../decisions/0077-a-passage-and-its-source.md)).

## What comes back

| Status | Meaning |
|---|---|
| `answered` | The answer is in `text` and `ui` |
| `needs_input` | A question; the last `ui` payload says which slot and offers choices if there are any |
| `needs_confirmation` | A write waits for the customer's yes. For a confirmation of the gateway, `confirmation` holds the request and its token. For a proposal of the runtime there is no token: nothing was sent yet |
| `refused` | Not allowed, stopped, an input the guard refused, or the session is busy. `error.code` says which |
| `failed` | The action failed, its outcome is not known, or the turn was interrupted. The text says which of these |

A channel answers a question with text or with `{ kind: 'ui_action', actionId: 'fill', value: { slot, value } }`; a choice with the `ui_action` the payload offered; a confirmation or a proposal with text (yes or no) or with the `confirm` and `cancel` actions; a confirmation of the gateway also with `{ kind: 'confirmation', token, accepted }`.

**Send a button's `value` back as it was given.** The `confirm` and `cancel` actions of a card carry `value: { question: <id> }`, and a press answers only the question whose id it carries: `{ kind: 'ui_action', actionId: 'confirm', value: { question } }`. A press to confirm with no id, with the id of an older card, or a second press on the same card changes nothing, and the answer says so. The same holds for a confirmation input whose token is not the one that waits. A typed yes counts only for the question the reply before it showed, so set `receivedAt` to when the message arrived: a yes received before the question was ready, or with no time that can be read, is not taken. Any other message while a write waits gives it up, and the answer says so.

Only the customer in person answers a question for a yes: a yes or a no from staff, from another agent or on someone's behalf is refused and leaves the question for the customer.

An outcome that is not known is told as such: "It is not known whether this was carried out". It is not told as failed and not tried again.

## How a message is handled

1. The way in: every text of the message, also inside the value of a press, is cut to 4,000 characters, stripped of characters that are not seen, and cleaned of card numbers and of things of the form of a secret, which become `[removed]`. Only this cleaned request is recorded, kept, routed, used as a value or sent on.
2. The mode is read: `stopped` refuses, `safe` lowers the ceiling to L0.
3. The session is taken. One turn per session runs at a time; a turn before it whose node died is ended first.
4. What the way in found is audited. A known attempt at the instructions is refused.
5. An open confirmation, proposal or question is continued, or the message is routed: by the packs' rules and patterns, and where those leave it open and the ceiling allows, by a model that picks one name of a closed list.
6. Each request is checked against the ceilings of tenant, agent and action, and against consent. Immediately before it is sent, the gate asks again, with the mode as it is at that moment. The action gateway then applies policy.
7. The answer is built from the results and checked.

Strategies: the fast path (L0) for greetings, approved answers and plain reads; routed (L1) with a model's classification; planned reads (L2) where a model chooses among an agent's reads, at most four. A write is requested at its action's lowest level. L4 and mandates are not built.

**Planned actions (L3).** With a ceiling of L3, a model may also propose one change among the agent's actions, if it has the pass for it: it was promoted, and its signed report covers this model, the engine and the tenant's packs as they are now (`proposals` in the options; the server passes `modelLife.proposals`). Without `proposals` no model proposes anything. The customer is shown the values and asked, as for any other change, and policy and consent hold. Only values that the engine finds in the customer's own message are taken; a choice, a day or a yes that the model made up is asked for. The pass is looked up again when the change is sent: after a rollback, or with a changed report, pack or route, it is refused, `runtime.action.refused` has the reason `model`, and the question is closed. A model without a pass may only name a change, without a value, at every level: the customer is asked whether they want it, and `runtime.change.named` is on record ([0095](../decisions/0095-a-model-may-name-a-change.md)). Of what one proposes that answered in place of the one with the pass only the name is kept, and `runtime.changes.withheld` is on record. An action that an overlay changed or added is never proposed by a model. Decision [0089](../decisions/0089-planned-actions.md).

Patterns are matched on at most 2,000 characters of a message, with the flags `iu`. Every pattern of the tenant's packs runs once on each text of a message, before anything else reads it, in groups with other work let in between; patterns are compiled once and kept.

## Writes and the customer's assent

No write is requested from the gateway on what the runtime understood from free text, unless the customer said yes in a later message, after they were shown what will be done.

- A write the gateway always asks about (`confirmation: 'always'`, risk `high` or `critical`) goes to the gateway, and the gateway's confirmation is the one question.
- Every other write is shown by the runtime first, with its values: a proposal. Only a yes in a later message sends it. If policy then asks the same question, the yes just given is passed on, so the customer is asked once.
- A press on a `choose` action says which request is meant and is never a yes: a write it leads to is shown first.
- A yes is to what was shown: the question's id, its action and its values. A proposal that no longer is what its question showed is dropped.
- A negation counts for the clause it stands in. "Do not freeze my card" is placed nowhere; "don't let anyone use my card, freeze it" is asked about before anything is changed.
- A message that says not to, asks a question, tells what happened or asks to be shown something (English and Arabic) is not sent to a write by the weight of patterns. It goes to a read, or the customer is asked which action is meant. Where a pack's rule places it at a write, the customer is first asked whether the change is wanted.
- Requests that wait behind a question or a yes are taken up when it is answered. Any other message clears them.

## Values a customer gives

A value is read exactly or asked again, and it is the whole answer: "500 USD", "18:00 London time" and "today or tomorrow at 18:00" are asked again. A number is the whole answer. Beside an amount the currency of the pack may stand, before or after it, as a code, a sign or a word ("500 AED", "٥٠٠ درهم", "1,500.50 dirhams"). A number in a longer message is not taken when a minus, a magnitude or another currency stands beside it: "transfer 500 USD" is answered "The amount has to be in AED. How much, in AED?" (decision 0092). An account identifier of ISO 13616 written in groups is taken without its spaces. A number is never read out of a longer one; a date is one full date that can be read one way; a date and time needs both, and is a time in the tenant's zone unless it states its own offset, for example `2027-01-05T06:30:00+04:00`. An answer that is plainly another request, or a question while a write is being filled, drops the open question and is handled as a new message. Details: decision 0041.

## Turns that are interrupted

Each turn is a stream of events in the tenant's store. A turn whose node died is taken up by the next message of its session, by a redelivery, or by a job on the queue `RESUME_QUEUE` (`runtime.resume`), for which the server runs a worker that calls `runtime.resume(scope, job)`.

- A step with a recorded result is not run again.
- A turn that is taken up again finds out and does not act. It sends no write and no yes. For a write or a yes that was started and has no recorded answer, it asks the gateway what became of the idempotency key (`actions.lookup`), which starts nothing. A read is asked again under the same key.
- It ends with what the gateway did, with "interrupted, nothing was changed", or with "not known, check before you try again" where the gateway cannot say. It is never told as failed with "start again" when a write may have been carried out.
- It leaves nothing open. A question or a confirmation the customer never saw is closed, and the customer is told to ask again.
- The same holds for every turn that does not end the ordinary way: a question is open only when the turn that showed it was conducted to its answer at its first try and then gave its session back. A turn that had its answer and lost the session at the last write, a turn that failed in the middle, and a turn whose store stopped answering leave nothing that a later "yes" or press could answer; a confirmation of the gateway is declined there.
- A message that could not be taken in at all (the store failed before the turn's first record) is answered with "send it again"; the session is as it was.
- Its answer is kept as a notice, and the next answer of the session begins with it: "About your earlier message: …". A message that is delivered again with the same `idempotencyKey` gets the answer directly.
- Not closed: a node that is suspended for longer than its lease, between the gate's check and the call to the gateway, can still send that one call late. This needs a fencing token checked by the gateway, which is not built.

## Kill switch and safe mode

```ts
await runtime.switches.set(scope, { mode: 'safe', by: actor, reason: 'incident 12' });
await runtime.switches.mode(scope);   // 'normal' | 'safe' | 'stopped'
```

`safe`: no model, no write, no accepted confirmation; reads at L0, approved answers, and documents found by their words only. A confirmation or a proposal that waits stays as it was, with the same id, and can be answered when the mode has passed. `stopped`: every turn is refused. Every change is audited. The mode is asked again before every step and before the answer is composed, so a turn that is running stops before its next step; if it had carried something out, the answer still says what was done, with the receipt. A mode that cannot be read counts as stopped. The switch for the whole deployment is the server's `platformMode`.

## Workflows

A message that asks for a workflow of a pack or of the tenant begins a **run**, which is followed step by step (the steps: [Packs](packs.md#workflows); the reasons: decision [0122](../decisions/0122-workflows-that-outlive-a-process.md)). A run is a record in the store and outlives the conversation, the session and the process.

- **Only the workflow chooses a step.** No model does, and staff cannot skip one or change a value.
- **The guards are those of any request.** The gateway, policy, consent and the switch are asked at every step. A write needs the customer's yes to the action with its values. An approval by staff comes on top and never replaces it.
- **While the customer is there** the run goes on in the turn, and its questions are those of the session. **While they are away** a worker does the jobs of the queue `RUN_QUEUE` with `runtime.runs.look(scope, { runId, at })`, both from the payload of the job. An action the customer has to be there for waits for them.
- **What was to be said meanwhile** stands before the next answer in any conversation of that customer.
- **Signed in at a lower level** than when they were there for the run, the customer is shown nothing of it: the first answer of a conversation says that something waits and that they have to sign in as they did then.
- **After an interruption** the run asks the gateway what became of its request. One that was never started is closed and sent anew. One whose end nobody knows waits for staff and is not sent again.
- **How long**: 15 minutes for an answer while nothing has happened yet, 7 days once the run is under way, 90 days for the run as a whole.

For staff: `runs.list`, `runs.get`, `runs.decide`, `runs.report` and `runs.end`; the [console](control-plane.md) has a screen for them.

## People who answer

Where a tenant has named queues, whatever policy, a limit or a workflow sends to a person, and whoever asks for one, opens a **case** (decision [0123](../decisions/0123-a-person-takes-over.md)). Without queues nothing of this happens, and the customer is told that nobody was told.

- **While it waits** the assistant goes on, and what is said is added to the case. **While a person has it** the assistant is silent: no model, no action, and an open question is closed. The answer of a turn then has the status `with_person` and no text.
- **`handoff` in an answer** says where the case stands, what was written to the customer since, and the way out. A client that waits asks `runtime.messages(scope, …)`, which the server has as `POST /v1/chat/messages`. A message counts as fetched when the client names it in its next question; what comes with the answer of a turn counts at once. A message that waits for the customer to sign in as they did holds back what a person wrote after it in the same case, and neither what became of that case nor anything of another; it comes after those. A message can arrive twice, always with the same id. The state `unknown` says that it could not be looked up for this answer: what the client knew still holds.
- **The settings** are `runtime.handoff`. They take effect by a change that a second person approves, because with them text of conversations is kept.
- **Times** are jobs of the queue `CASE_QUEUE`, which the server's worker gives to `runtime.desk.look(scope, job)`: 72 hours of waiting, 15 minutes for whoever has it to answer (both to be set), 24 hours for the customer, 30 days for all of it.
- **A summary** is made of what is on record. Where a deployment lets a model word answers, one words it beside the facts, and it is marked as that.
- **A channel that can send by itself** gives the server an `OutboundPort`. None that ships does.

For staff: `desk.list`, `get`, `take`, `send`, `suggest`, `note`, `still`, `putBack` and `end`, each with who does it; the [console](control-plane.md#answering-customers) has a screen for them.

## Audit records

Of a case: `runtime.handoff.set`, `runtime.case.opened`, `.taken`, `.message`, `.message.held`, `.note`, `.released`, `.closed`, `.refused` and what a model made of its summary. Of a workflow: `runtime.run.started`, `.assented`, `.approval.asked`, `.approval.decided`, `.approval.expired`, `.event`, `.ended` and `.refused`. Of a turn: `runtime.turn.completed`, `runtime.turn.refused`, `runtime.turn.failed`, `runtime.action.refused`, `runtime.confirmation.refused`, `runtime.guard.input`, `runtime.guard.result`, `runtime.answer.rejected`, `runtime.plan.rejected`, `runtime.disclosure.shown`, `runtime.mode.changed`. They hold identifiers, categories, counts and levels, and no text of the customer.

`runtime.trace(scope, sessionId, turnId)` gives how a turn was handled: routes, strategy, level, model calls, how the answer was checked. It lives as long as the session. `runtime.turns(scope, { before, sessionId, limit })` lists how messages were handled, newest first, without a text of the customer.

## What is kept

The dialogue state (the one open question and what it is about: a value, a confirmation or a proposal; requests that wait), each turn's answer, and at most three notices, for the shorter of 24 hours and the pack's retention for `memory`. All of it is the cleaned text of the way in. No history of the conversation is kept and none is given to a model, but for tenants with queues (below). The record of how each turn was handled holds no text and stays until the retention rule `transcripts` removes it.

A run of a workflow keeps the values it needs until it ends; the rest of its record goes with the retention rule `workflows`.

With queues, the answer of each turn is kept with the customer's message and what the gateway did, for 24 hours at most, and goes into a case when one is opened. The text of a case goes 90 days after its end, for somebody who has not signed in after 24 hours; the rest with the retention rule `cases`, which can also shorten the 90 days and which no pack sets by itself.

`runtime.personal` is what requests about personal data and retention need: `source` gives out and erases what is kept about a customer, `target` purges the records of turns, `turnsOf` names a customer's turns. With the option `erasures` a turn that runs cannot undo an erasure: it ends without an answer (decision 0113).

## Limits to know

- The grounding check fails closed: every number, date, time, link, identifier and name of an answer must be in the turn's evidence, and every other word must be in the evidence or on a closed list of safe wording. Evidence is what an action's result or a cited passage of this turn holds, and nothing else: not what the customer wrote, not an action's title, not a sentence of the engine. Fixed texts of the engine and the packs, and the lines the runtime built itself, pass only whole, as they stand. Every sign that is not a letter, a digit or one of a closed set of punctuation marks fails. It still passes a true value of a result under the wrong label, and a claim with no figure, date, name or identifier in it: a negation, a wrong word for a state, "soon", "all". The full list is in decision 0042. This is why answers are built from templates by default.
- The closed list rejects honest wordings of a real model; the built text is then sent. How often that happens with a real model is not measured yet.
- The guards are lists of known forms. They miss new phrasings and sometimes catch harmless text. Card numbers are found by checking the stretches of 13 to 19 digits of a run of digits: a long reference number that is not on record for the turn is often taken for one and removed. Account identifiers of ISO 13616 that pass their check, and dates, are left alone (decision 0043).
- A typed yes is tied to its question by when the message arrived (`receivedAt`), as the way in states it. A press is tied by the question's id.
- The offline model classifies nothing. The evaluation run uses a keyword stub where rules leave a request open and counts those cases apart; they say nothing about a real model.
- Text is sent whole, after it was checked, not token by token.
- A workflow is followed only for a customer who is known by an id and is there in person. For anybody else, and in safe mode, no run begins, and the message goes to the first action of the workflow like any other request.
- The customer hears of an approval only when they write again, unless the workflow notifies them through an action.
- Nobody is called when a case waits. What a person said to the customer is unknown to the assistant when it is back.

## Evaluations

`npm run evals` runs every set of every pack against the runtime, offline, and fails below a threshold or a baseline. `node tools/run-pack-evals.mjs --details` lists every case and whether rules or the stub decided it. A grounding case passes only when its answer was actually checked against evidence; the run reports how many were.

The figures measure known cases only. On paraphrases nobody tuned for (`tools/tests/paraphrases.ts`), rules alone placed 15 of 40 for the bank pack, 4 of 12 for the generic pack and 6 of 12 for the hospitality pack, and 1 of the 10 Arabic messages. Quality on unseen messages rests on a real model, which has not been tried yet (WP13). The paraphrase set is used in tests for safety only: no change is carried out by a first message.
