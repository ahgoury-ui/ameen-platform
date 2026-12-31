# 0127 — What is counted, what a plan makes of it, and who sends the invoice

Date: 2027-01-01. Work package: WP19, part A. Written before the code; what the build changed is changed here. How to use it: the guide [Usage, plans and invoices](../guides/usage-and-plans.md).

**In one sentence.** Usage is not measured beside the signed ledger but read out of it, by one function that the server and an offline tool share; a plan is data that turns closed counts into lines; and a port hands the lines to whatever sends invoices.

A tenant without a plan is counted and nothing else: no limit, no invoice, no notice.

## What one of each is

A period is a calendar month in UTC, by the time the ledger recorded an entry.

| Measure | One of it is | Not counted |
| --- | --- | --- |
| Turn | a message that the assistant answered, asked back about, asked to confirm or to sign in for, or handed to a person | a message that was refused, that failed, or that a plan turned away; a repeat of a message; **a message whose turn had to be taken up again because our server stopped** |
| Message, by channel | a turn, or a message that a person of the tenant answers | the same |
| Conversation | the first counted turn of a session, and every other counted turn of that session in the 24 hours after it | |
| Action | a change that was carried out in a system of the tenant, by its signed receipt; also one that staff settled as carried out | one that failed, was refused, was undecided, or whose outcome is not known |
| Read | the same for an action that only reads | the same |
| Voice, in milliseconds | sound of a customer that was understood as text, or an answer that was spoken to them | silence, a sound nobody could make out, a provider that failed, our own fixed sentences; the same sound sent again and the same part of an answer heard again, within a day |
| Model tokens and cost | what the providers reported for the calls of the tenant | |

- *A sign-in begins another session and so another conversation.* The two are different callers to the platform, and joining them would mean to keep who they were.
- The length of what is spoken to a customer is computed from its letters. It is an estimate, and said to be one. Milliseconds are added up exactly and become minutes once, for the whole period.
- A sound is claimed before it is written down, and the customer is served whether that works or not: a stop in between leaves it free, never twice.
- **Voice is counted on the web only**: a second channel with speech writes the same entry with its own name.
- Model cost is cost to the operator. It is never a measure of a plan, the plan's format has no place for it, and the page of a plan does not show it. A tenant sees it where it always did, beside its own budget.

Nothing counted names a customer, a session, an action or a text. The counts are numbers, and the entries they come from name a turn by its id, as before.

## Why the ledger, and how the two are held together

*A counter in the store, raised at the end of a turn*, was refused. It is a second truth: a stop between the counter and the ledger makes them differ, two servers make them differ, and nobody could show which one is right.

So the ledger is the only place that is written to, and a count is a pure function over its records in their order: `(state, record) → state`. The server runs it as records come and keeps the state in one document, changed only over the version it read. A process that dies between reading and writing has counted nothing; two that count at once write the same or one of them loses. The state says up to which record it goes. Lose the document, and it is computed again. It also holds the hash of that record: when the ledger is not the one that was counted any more, because it was damaged and two people let it go on, it is counted again as it is now. What was lost with it is then not charged, and a month that is closed stays closed.

The ledger's format does not change. Entries carry free data, and these were added:

| Entry | Why |
| --- | --- |
| `runtime.turn.completed`: `channel`, `opens`, `resumed` | which channel; whether a conversation begins; whether it was taken up again |
| `runtime.turn.resumed` | written before a turn that a stopped server left is gone on with |
| `voice.sound.used` | how long one sound was |
| `metering.models.counted` | what the calls to models of a period add up to, once before it is closed: their records are not in the ledger |
| `metering.plan.set` | the plan of the tenant from a period on, with its whole content, and the record of the decision it was made over: of two made over the same one, the first holds |
| `metering.limit.near`, `metering.limit.reached` | the notice, once for each measure and period; two servers in the same moment can both write it |
| `metering.period.closed` | the figures of a period, and the plans of the tenant whole, signed as any entry is |

**Stops.** An entry can be in the ledger although its writer never learned it. The turn is then taken up again, and first of all that is written down. Whoever counts and finds `resumed` or `failed` for a turn it has counted takes that turn, and the conversation it began, off again. Such a turn is free also when it ends well in the end: the customer waited because of us. The entry of a slow server that comes after `resumed` counts nothing either.

**Closing.** An hour after a month is over, a closing entry is written. It is valid only if it names the period that is open and its figures and plans are the count of everything before it; one that something slipped in front of is passed over, and the next round writes another. The first valid one closes the period, whoever wrote it. From then on it never changes: what belongs to a closed period and comes later (an outage, a turn that is taken off afterwards) goes into the period that is open, which says how much of it came late. A figure can therefore be below zero in theory; it is shown so, and charged as nothing.

**The check anybody can repeat.** `npm run verify:usage -- <export.jsonl> --keys <keys.json>` verifies the export as `verify:ledger` does, runs the same function over it and compares every closing entry with its own count. `--lines` also prints the lines. It is red when a statement differs from the ledger, also when a right one came after it.

**What is provable later.** A period can be counted again for as long as the ledger holds the records from its beginning. Once retention took a part, the check says *stated, not counted again*: the statement is still signed. It carries the plans too, because the records that set them go with the others and every later month would else be charged by nothing; so the months after it are counted and charged as before. When a tenant is erased, its ledger goes with it. Before that the open period is closed early and the invoice is made at the platform; its entry in the platform's ledger has the figures and the hash of the closing entry. An export the tenant took proves the rest. A failure there does not hold up an erasure; it is recorded.

**Records from before this version** have no channel and say nothing of conversations: they count as turns and actions, their channel is "not known", and no conversation is counted for them.

## Plans

A plan is a document: `id`, `title` in two languages, `edition` (`cloud`, `dedicated`, `private`), `currency`, a fee for each period, `features`, and for each measure what is included and what happens above: `charge` with a price, or `stop`. A measure that is not named is neither limited nor charged. Amounts are exact decimal text; nothing is rounded and no tax is computed, because both depend on where the operator is and belong to the system that sends the invoice.

- **Versions never change.** A changed plan is a new version. A tenant has a version, not "the plan".
- **Two people** at the platform for a new version and for giving one to a tenant. The tenant's ledger gets the whole content.
- **A date.** A plan holds from a period on, the open one or a later one; one period is charged by one plan. *Changing in the middle of a month and splitting it* was refused: every included amount would need a rule for halves.
- `stop` can be set for conversations, turns and voice minutes. **Not for actions and not for messages**: an action that was begun is carried out, and a message to a person of the tenant is not ours to stop.
- `features` are `voice` and `whatsapp`, the parts that are switched on for a tenant. The plan is asked when such a channel is switched on. One that is on stays on, because a change of plan must not cut a customer off in the middle of a sentence; the operator sees it. Without a plan both are open, as now.
- **No plan can name** erasure, access requests, export, archive, ledger, kill switch, sign-in or anything else that protects a tenant or its customers. The list of features is closed, and a test holds it.
- The repository has example plans with made-up names and amounts, in the currency `XTS`, which ISO 4217 keeps for tests.

## A limit

It is asked once in a turn, before anything is planned, and only for **a new request**. A yes, a no, a value that was asked for, a choice that was offered, "cancel", and everything in a conversation with a person go on. A new request while a question waits is turned away and the question stays open. The limit on conversations is asked only when the turn would begin one. What is turned away is told in words, in the customer's language, is free, and is recorded. Sound is refused before anybody is given it, and the customer goes on in writing; of that only the notice is on the ledger, not each refusal.

- **When the count cannot be read, the turn goes on.** The other way was considered, because everything else here fails closed. But a limit protects no person and no data: it is money between two companies, the ledger still holds every turn, and the harm of a wrong "no" falls on somebody who has nothing to do with it. What was read before still holds: a period that was used up stays used up. The trouble is in the log.
- *When the plan cannot be read* while a channel is switched on, it is not switched on: nobody is cut off by that.
- A server asks the ledger at most every ten seconds and adds what it did itself; a plan that was given just now is known to all within that time. With several servers a tenant can be over by what runs in those seconds. A "no" is never given from an estimate: before it, the ledger is counted.
- Near the limit (80 %, or what the plan says) and at it, the tenant's ledger gets an entry, which also goes to the tenant's SIEM, and the console shows it.

## The invoice

`BillingPort` in the kernel: `send` an invoice, `lookUp` what became of it. An invoice has an id made from the tenant and the period, the account reference the operator typed in, the lines and the total. **Sending the same id twice is sending it once**: an adapter has to hold that, and the shared tests of the port check it. An outcome is `accepted`, `paid`, `refused` or `not_known`, and "not known" is kept and shown as that.

The steps are written down before they are done: the invoice is made, recorded in the platform's ledger, marked as being sent, sent, and its outcome kept. Whoever finds it marked for ten minutes looks it up first and sends it again under the same id. What goes on the ledger is kept with the invoice until the ledger has it; a stop in between can write such an entry twice, with the same id of the invoice, and never not at all.

- **The adapter that is there** makes a document and sends nothing: the operator downloads it and says afterwards what came of it. It needs no account and no network.
- **No adapter for a payment company** was built. The owner has chosen none; which one is possible depends on the country and on a contract; and code that moves money and was never run against the real thing is worse than none. When one comes: it is constructed by the server, its key comes from the vault, it speaks HTTP through the kernel's egress as every other adapter, and a notice that comes in is untrusted input with a signature over its raw bytes, as in [0124](0124-whatsapp.md). A notice may only make us look the invoice up.
- **No card data, ever.** There is no field for it, and an account reference that looks like a card number is refused.
- A tenant without a plan gets no invoice, and neither does a period before the plan.

## Who sees what

The tenant sees its own usage, plan and invoices (`usage.read`); the operator sees all of them (`platform.tenants.read`). Nobody sees another's: a tenant's route has no field for a tenant. What models cost is in the operator's view of the usage, and in no answer about the tenant's plan.

## Left for later

Part B gives a trial a plan, which needs nothing new here. A plan that stops when the count cannot be read is thinkable for it, and was not built.
