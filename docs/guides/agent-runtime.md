# Agent runtime

`@ameen/agent-runtime` conducts a turn: one message of a customer in, one governed answer out. It decides where the message goes, asks for what is missing, requests actions through the action gateway, and checks what it says. It holds no industry knowledge; that comes from the tenant's packs. Decisions 0039 to 0048 give the reasons.

## Using it

```ts
const runtime = createAgentRuntime({ storage, ledger, packs, actions, model, consent, tenant, customerName, platformMode });
const response = await runtime.run(scope, request);          // TurnRunnerPort
for await (const event of runtime.stream(scope, request)) …  // status, text, ui, done
```

Only the server constructs the things it is given. `storage`, `ledger`, `packs` and `actions` are required. Without `model` everything is routed by rules and answered from templates.

| Option | What it is for |
|---|---|
| `tenant` | Loads the tenant when the call is not inside `withTenant` |
| `customerName` | The customer's verified full name, for anonymisation in model calls. Never free text |
| `platformMode` | The kill switch of the whole deployment, asked before every step |
| `wording` | `template` (default): answers are built from results. `model`: a model words them and the wording is checked |
| `requiredConsent` | Purposes a customer must have consented to before an action on data that is not public |
| `suggestions` | After a plain answer, ask the pack's suggestion action |
| `limits` | Times and bounds, see `DEFAULT_LIMITS` |

## What comes back

| Status | Meaning |
|---|---|
| `answered` | The answer is in `text` and `ui` |
| `needs_input` | A question; the last `ui` payload says which slot and offers choices if there are any |
| `needs_confirmation` | A write waits for the customer's yes; `confirmation` holds the request |
| `refused` | Not allowed, stopped, an input the guard refused, or the session is busy. `error.code` says which |
| `failed` | The action failed, its outcome is not known, or the turn was interrupted. The text says which of these |

A channel answers a question with text or with `{ kind: 'ui_action', actionId: 'fill', value: { slot, value } }`; a choice with the `ui_action` the payload offered; a confirmation with text (yes or no), with the `confirm` and `cancel` actions, or with `{ kind: 'confirmation', token, accepted }`. Any other message while a confirmation waits declines it, and the answer says so.

An outcome that is not known is told as such: "It is not known whether this was carried out". It is not told as failed and not tried again.

## How a message is handled

1. The mode is read: `stopped` refuses, `safe` lowers the ceiling to L0.
2. The session is taken. One turn per session runs at a time; a turn before it whose node died is ended first.
3. The input guard: known attempts at the instructions are refused, card numbers are removed.
4. An open confirmation or question is continued, or the message is routed: by the packs' rules and patterns, and where those leave it open and the ceiling allows, by a model that picks one name of a closed list.
5. Each request is checked against the ceilings of tenant, agent and action, and against consent, and is then sent to the action gateway, which applies policy.
6. The answer is built from the results and checked: every number, date, time, link and name must be in the results, in a cited passage, in what the customer said or in the pack's fixed texts.

Strategies: the fast path (L0) for greetings, approved answers and plain reads; routed (L1) with a model's classification; planned reads (L2) where a model chooses among an agent's reads, at most four. A write is always requested at L3 and is never chosen by a model. L4 and mandates are not built.

Patterns are matched on at most 2,000 characters of a message, with the flags `iu`, each distinct pattern once per message, compiled once and kept.

## Turns that are interrupted

Each turn is a stream of events in the tenant's store. A turn whose node died is taken up by the next message of its session, by a redelivery, or by a job on the queue `RESUME_QUEUE` (`runtime.resume`), for which the server runs a worker that calls `runtime.resume(scope, job)`.

- A step with a recorded result is not run again.
- A request that was sent and has no recorded result is sent again with the same idempotency key, so the gateway carries nothing out twice.
- A turn that is taken up again starts no write and sends no yes. It ends with "interrupted, nothing was changed", or with "not known" where a write had been sent and the gateway cannot say what became of it.
- A message that is delivered again with the same `idempotencyKey` gets the same answer.

## Kill switch and safe mode

```ts
await runtime.switches.set(scope, { mode: 'safe', by: actor, reason: 'incident 12' });
await runtime.switches.mode(scope);   // 'normal' | 'safe' | 'stopped'
```

`safe`: no model, no write, reads at L0 and approved answers only. `stopped`: every turn is refused. Every change is audited. A turn that is running stops before its next step. A mode that cannot be read counts as stopped. The switch for the whole deployment is the server's `platformMode`.

## Audit records

`runtime.turn.completed`, `runtime.turn.refused`, `runtime.turn.failed`, `runtime.action.refused`, `runtime.confirmation.refused`, `runtime.guard.input`, `runtime.guard.result`, `runtime.answer.rejected`, `runtime.plan.rejected`, `runtime.disclosure.shown`, `runtime.mode.changed`. They hold identifiers, categories and levels, and no text of the customer.

`runtime.trace(scope, sessionId, turnId)` gives how a turn was handled: routes, strategy, level, model calls, how the answer was checked. It lives as long as the session.

## What is kept

The dialogue state and each turn's answer, for the shorter of 24 hours and the pack's retention for `memory`. No history of the conversation is kept and none is given to a model.

## Limits to know

- The grounding check reads forms. A true figure with the wrong label, or a claim with no figure, date or name in it, passes. This is why answers are built from templates by default.
- The guards are lists of known forms. They miss new phrasings and sometimes catch harmless text.
- The offline model classifies nothing. The evaluation run uses a keyword stub where rules leave a request open and counts those cases apart; they say nothing about a real model.
- Text is sent whole, after it was checked, not token by token.
- Workflows are used only as routes to their first action.

## Evaluations

`npm run evals` runs every set of every pack against the runtime, offline, and fails below a threshold or a baseline. `node tools/run-pack-evals.mjs --details` lists every case and whether rules or the stub decided it.
