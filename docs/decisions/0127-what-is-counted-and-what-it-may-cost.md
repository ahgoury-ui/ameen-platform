# 0127 — What is counted, what a plan makes of it, and who sends the invoice

Date: 2027-01-01. Work package: WP19, part A. Written before the code; what the build changed is changed here. How to use it: the guide [Usage, plans and invoices](../guides/usage-and-plans.md).

**In one sentence.** Usage is not measured beside the signed ledger but read out of it, by one function that the server and an offline tool share; a plan is data that turns closed counts into lines; and a port hands the lines to whatever sends invoices.

A tenant without a plan is counted and nothing else: no limit, no invoice, no notice.

## What one of each is

A period is a calendar month in UTC, by the time the ledger recorded an entry.

| Measure | One of it is | Not counted |
| --- | --- | --- |
| Turn | a message that the assistant answered, asked back about, asked to confirm or to sign in for, or handed to a person | a message that was refused, that failed, or that a plan turned away; a repeat of a message; in a call the keys, the notice, the digits of a sign-in and what is said again; taking a request to a person back; **a message whose turn had to be taken up again because our server stopped** |
| Message, by channel | a turn, or a message that a person of the tenant answers | the same |
| Conversation | the first counted turn of a session, and every other counted turn of that session in the 24 hours after it | |
| Action | a change that was carried out in a system of the tenant, by its signed receipt; also one that staff settled as carried out | one that failed, was refused, was undecided, or whose outcome is not known |
| Read | the same for an action that only reads | the same |
| Voice, in milliseconds | sound of a customer that was understood as text, or an answer that was spoken to them | silence, a sound nobody could make out, a provider that failed, our own fixed sentences; the same sound sent again and the same part of an answer heard again, within a day |
| Call, in milliseconds | the time of a caller from their agreement to the notice until the call is over: from our words to what they bring back, at most five minutes a step | the notice; the time we work on an answer; the step at which we end the call; what comes after the last step when nobody says that the call is over; silence and noise are counted, because the line is held for them |
| Model tokens and cost | what the providers reported for the calls of the tenant | |

- *A sign-in begins another session and so another conversation.* The two are different callers to the platform, and joining them would mean to keep who they were.
- The length of what is spoken to a customer is computed from its letters. It is an estimate, and said to be one. Milliseconds are added up exactly and become minutes once, for the whole period.
- A sound is claimed before it is written down, and the customer is served whether that works or not: a stop in between leaves it free, never twice.
- **Sound is counted on the web only.** In a call the platform hears no sound: the provider makes text of it. What there is to count is time, and it has a measure of its own.
- Model cost is cost to the operator. It is never a measure of a plan, the plan's format has no place for it, and the page of a plan does not show it. A tenant sees it where it always did, beside its own budget.

### The time of a call

`call.time.used` says how long a call has come to, `{ call, from, ms }`: `ms` is the whole time so far, and `from` what the ledger had before. It is written before the step is taken, and at the end of the call. A step that comes twice, a second end, and two servers at either may each write an entry; the count takes only what goes beyond the longest it has, so nothing is there twice. An entry that could not be written is made up for by the next one; only the last of a call has none after it, and what it would have said is free.

- **Our own clock measures, and nothing the provider says.** Its message that a call is over is taken for that, whoever's call it is by the signature; the length, the times and the price in it are not read.
- **A call of which nobody says that it ended** counts up to the last thing its caller brought. News that comes late adds at most five minutes.
- **A call that we end** (the kill switch, safe mode, the channel turned off, the plan, thirty minutes, an answer that never came, silence) is counted up to the step before. A step in which the caller was heard and the answer then failed is counted when the call goes on: the line was held.
- *Counting a call from its beginning to its end by the provider's message* was refused: it charges for our slowness and for the notice nobody asked for, it makes untrusted input the measure, and a message that is lost leaves nothing or a guess.

**What differs from the provider's own bill.** The provider bills its line, and this is no copy of that. How is in its contract, which was not looked up for this; as is common, it counts from when the call is answered, with the notice, our working time and our last words, by its own clock; it rounds each call by its own terms, while this adds up milliseconds and rounds a month once; it bills calls that nobody agreed in, those that were not taken because a limit was reached, and speech recognition or speech that it charges for by itself. So its sum is higher as a rule. Whoever resells the line puts that into the price of a minute, or takes the provider's bill as it is; the two are not expected to agree, and nothing compares them.

Nothing counted names a customer, a session, an action or a text. The counts are numbers, and the entries they come from name a turn by its id, as before.

## Why the ledger, and how the two are held together

*A counter in the store, raised at the end of a turn*, was refused. It is a second truth: a stop between the counter and the ledger makes them differ, two servers make them differ, and nobody could show which one is right.

So the ledger is the only place that is written to, and a count is a pure function over its records in their order: `(state, record) → state`. The server runs it as records come and keeps the state in one document, changed only over the version it read. A process that dies between reading and writing has counted nothing; two that count at once write the same or one of them loses. The state says up to which record it goes. Lose the document, and it is computed again. It also holds the hash of that record: when the ledger is not the one that was counted any more, because it was damaged and two people let it go on, it is counted again as it is now. What was lost with it is then not charged, and a month that is closed stays closed.

The ledger's format does not change. Entries carry free data, and these were added:

| Entry | Why |
| --- | --- |
| `runtime.turn.completed`: `channel`, `opens`, `resumed` | which channel; whether a conversation begins; whether it was taken up again |
| `runtime.turn.completed`: `aside` | the message only took a request to a person back, or did as much for a sign-in |
| `runtime.turn.resumed` | written before a turn that a stopped server left is gone on with |
| `voice.sound.used` | how long one sound was |
| `call.time.used` | how long a call has come to, under its digest |
| `metering.models.counted` | what the calls to models of a period add up to, once before it is closed: their records are not in the ledger |
| `metering.plan.set` | the plan of the tenant from a period on, with its whole content, and the record of the decision it was made over: of two made over the same one, the first holds |
| `metering.limit.near`, `metering.limit.reached` | the notice, once for each measure and period |
| `runtime.limit.refused`, `runtime.limit.passed` | that a request was turned away, or went to people all the same |
| `metering.period.closed` | the figures of a period, and the plans of the tenant whole, signed as any entry is |

**Entries that are there once.** The notices of a plan and the entries of an invoice are what others count by, so two servers and a stop must leave one. `appendOnce` of the ledger looks through every record up to the end it would write at, and the store takes the entry at exactly that end only; when somebody else got in, what they wrote is looked at too. *A derived id for each entry* was refused: the ledger has no index of ids, and a second place that knows them would be a second truth.

**Stops.** An entry can be in the ledger although its writer never learned it. The turn is then taken up again, and first of all that is written down. Whoever counts and finds `resumed` or `failed` for a turn it has counted takes that turn, and the conversation it began, off again. Such a turn is free also when it ends well in the end: the customer waited because of us. The entry of a slow server that comes after `resumed` counts nothing either.

**Closing.** An hour after a month is over, a closing entry is written. It is valid only if it names the period that is open and its figures and plans are the count of everything before it; one that something slipped in front of is passed over, and the next round writes another. The first valid one closes the period, whoever wrote it. From then on it never changes: what belongs to a closed period and comes later (an outage, a turn that is taken off afterwards) goes into the period that is open, which says how much of it came late. A figure can therefore be below zero in theory; it is shown so, and charged as nothing.

**By which time a month is over.** Without a bound one wrong reading closes every month up to it, for good: a year of invoices, and a year in which everything counts in one month. So no clock closes a month by itself. The platform keeps the newest time its rounds came to, and a round moves it on only by a reading at most three days ahead of it. A server whose clock is further ahead is not believed: months are closed, invoices made and old ones removed by the kept time, the log says so in every round, and the platform's ledger once for each day of the kept time (`metering.time.doubted`). The rounds move the time and not the customers, so a tenant of whom nothing comes is closed like any other.

**The first time has nothing before it**: on a new platform, in the first round after an update, in a store that forgets. So it does not rest on one clock either. It is held against what a person last did at the platform: a clock more than three days after that is doubted like any other, and a person says which day it is. What servers write by themselves is no witness, because they write it when they start, by the very clock that is in question. And no month is closed before the first time has gone on for a day; a clock that says less meanwhile begins it anew. Only a tenant that is settled for good on that day has its month closed.

- *Two servers that agree* was refused as the bound: a server has a new name at each start, so one that starts twice would agree with itself, and where there is one server there is nobody to agree with.
- *The newest entry of the ledgers as the time* was refused: the same wrong clock writes them, and a quiet platform would close nothing.
- After more than three days without any server the right clock is doubted as well. Then a person says which day it is, and it is taken only from a server that has that day itself: two witnesses, a person and a clock, and neither alone (`metering.time.confirmed`).
- *A tool that opens closed months again* was not built: it would be a second way to change signed figures, and longer than the rest of this. The guide has the repair with what is there: a plan that turns nobody away, from the month that is open, by two people.

**The check anybody can repeat.** `npm run verify:usage -- <export.jsonl> --keys <keys.json>` verifies the export as `verify:ledger` does, runs the same function over it and compares every closing entry with its own count. `--lines` also prints the lines. It is red when a statement differs from the ledger, also when a right one came after it.

**What is provable later.** A period can be counted again for as long as the ledger holds the records from its beginning. Once retention took a part, the check says *stated, not counted again*: the statement is still signed. It carries the plans too, because the records that set them go with the others and every later month would else be charged by nothing; so the months after it are counted and charged as before. What was taken can also be missing in the month after the cut: a turn from before it that was taken off later, the end of a slow one, where the calls to models had got to. A statement about such a month that differs is called *stated* as well and not wrong, when nothing was counted between what it covers and itself and the plan is the one the ledger has. Every later month is counted again in full. Cut exactly between two statements about one month, the first is shown, because nothing is left that says it was passed over. When a tenant is erased, its ledger goes with it. Before that the open period is closed early and the invoice is made at the platform; its entry in the platform's ledger has the figures and the hash of the closing entry. An export the tenant took proves the rest. A failure there does not hold up an erasure; it is recorded.

**Records from before this version** have no channel and say nothing of conversations: they count as turns and actions, their channel is "not known", and no conversation is counted for them.

## Plans

A plan is a document: `id`, `title` in two languages, `edition` (`cloud`, `dedicated`, `private`), `currency`, a fee for each period, `features`, and for each measure what is included and what happens above: `charge` with a price, or `stop`. A measure that is not named is neither limited nor charged. Amounts are exact decimal text; nothing is rounded and no tax is computed, because both depend on where the operator is and belong to the system that sends the invoice.

- **Versions never change.** A changed plan is a new version. A tenant has a version, not "the plan".
- **Two people** at the platform for a new version and for giving one to a tenant. The tenant's ledger gets the whole content.
- **A date.** A plan holds from a period on, the open one or a later one; one period is charged by one plan. *Changing in the middle of a month and splitting it* was refused: every included amount would need a rule for halves.
- `stop` can be set for conversations, turns, voice minutes and call minutes. **Not for actions and not for messages**: an action that was begun is carried out, and a message to a person of the tenant is not ours to stop.
- `features` are `voice`, `whatsapp` and `calls`, the parts that are switched on for a tenant. The plan is asked when such a channel is switched on. One that is on stays on, because a change of plan must not cut a customer off in the middle of a sentence; the operator sees it. Without a plan all are open, as now.
- **No plan can name** erasure, access requests, export, archive, ledger, kill switch, sign-in or anything else that protects a tenant or its customers. The list of features is closed, and a test holds it.
- The repository has example plans with made-up names and amounts, in the currency `XTS`, which ISO 4217 keeps for tests.

## A limit

It is asked once in a turn, before anything is planned, and only for **a new request**.

**Two things always pass**, on every channel, also where a plan includes nothing: a person who is asked for, and what is urgent. Somebody whose card was stolen is not told to wait for the first of the month because two companies agreed on a number. It must not become a way to a free answer, so only the handing over is done: the message goes to the tenant's queue, what else it says is not answered, and no model is asked. Rules and patterns of the packs say that a person is asked for, whichever rule stands first; a message that only perhaps asks for one is asked back, as always. It counts as a turn, and the ledger has `runtime.limit.passed` with what it passed for.

- *What is urgent* had no mark anywhere: the packs had none, and the engine only a list of words that no document answers, with complaints in it. A rule of a pack can now be marked `urgent`; the bank marks lost, blocked and disputed cards. Of the engine's list the words for danger to people or to what is theirs count as well, and complaints do not.
- *"Urgent" that is taken back or only asked about* ("not urgent at all: where is my order", "what does the word urgent mean") is none. This holds for that one word and in plain forms. A word for injury, loss, theft, fraud or fire is danger whatever stands around it, also in "I'm not hurt but my wife is" and "not urgent, but my card was stolen": whoever denies one often goes on with what is the matter. *Reading such a denial as well* was tried and refused; a person who is told for nothing is the smaller mistake. In any doubt the message goes to people: "they told me it is not urgent". A rule that a pack marks as urgent holds as it is written.
- **Without a desk** the answer is the one without a plan: the pack's action for a person, or the action of the urgent rule with its question and its yes. Where there is neither, the customer is told whom to turn to.
- A request in words that no rule knows is not recognised without a model. So every refusal says which words lead to a person.
- Sound on the web stays refused once its minutes are used up: to hear whether it is urgent is the very thing that costs. The page says so, and the customer writes.

The rest: A yes, a no, a value that was asked for, a choice that was offered, "cancel", and everything in a conversation with a person go on. A new request while a question waits is turned away and the question stays open. The limit on conversations is asked only when the turn would begin one. What is turned away is told in words, in the customer's language, is free, and is recorded. Sound is refused before anybody is given it, and the customer goes on in writing; of that only the notice is on the ledger, not each refusal.

**A call** is always taken as far as the plan goes, because a caller has no other way to say that it is urgent. Where its minutes are used up, the caller hears after the notice that only a person can be asked for. Key 0 and words go to the engine, which takes them for that and for nothing else; any other request, other keys and a second silence end the call with a sentence, and nothing is done with what was said last. It goes on while a yes or a value is waited for, and while somebody waits for a person or has one; what a yes began is carried out and told. An action is never interrupted, because the limit is only asked before a step is begun. The limits on turns and conversations hold in a call as anywhere.

- **When the count cannot be read, the turn goes on.** The other way was considered, because everything else here fails closed. But a limit protects no person and no data: it is money between two companies, the ledger still holds every turn, and the harm of a wrong "no" falls on somebody who has nothing to do with it. What was read before still holds: a period that was used up stays used up. The trouble is in the log.
- *When the plan cannot be read* while a channel is switched on, it is not switched on: nobody is cut off by that.
- A server asks the ledger at most every ten seconds and adds what it did itself; a plan that was given just now is known to all within that time. With several servers a tenant can be over by what runs in those seconds. A "no" is never given from an estimate: before it, the ledger is counted.
- Near the limit (80 %, or what the plan says) and at it, the tenant's ledger gets an entry, which also goes to the tenant's SIEM, and the console shows it.

## The invoice

`BillingPort` in the kernel: `send` an invoice, `lookUp` what became of it, each within the scope of the platform, as every port. What it is given, the document the operator saves and the entry in the ledger hold no figures of models: what they cost is the operator's, and is seen in its view of the usage. An invoice has an id made from the tenant and the period, the account reference the operator typed in, the lines and the total. **Sending the same id twice is sending it once**: an adapter has to hold that, and the shared tests of the port check it. An outcome is `ready` (it lies here for a person to take and send), `accepted`, `paid`, `refused` or `not_known`, and "not known" is kept and shown as that.

The steps are written down before they are done: the invoice is made, recorded in the platform's ledger, marked as being sent, sent, and its outcome kept. Whoever finds it marked for ten minutes looks it up first and sends it again under the same id. What goes on the ledger is kept with the invoice until the ledger has it; it is written with `appendOnce`, so a stop in between or a second server leaves it there exactly once.

- **The adapter that is there** makes a document and sends nothing: the operator downloads it and says afterwards what came of it. It needs no account and no network.
- **No adapter for a payment company** was built. The owner has chosen none; which one is possible depends on the country and on a contract; and code that moves money and was never run against the real thing is worse than none. When one comes: it is constructed by the server, its key comes from the vault, it speaks HTTP through the kernel's egress as every other adapter, and a notice that comes in is untrusted input with a signature over its raw bytes, as in [0124](0124-whatsapp.md). A notice may only make us look the invoice up.
- **No card data, ever.** There is no field for it, and an account reference that looks like a card number is refused.
- A tenant without a plan gets no invoice, and neither does a period before the plan.

**How long an invoice is kept** is a rule of the operator, `invoicesKeptMonths`, from 12 to 360 months after its own; without it none is removed. The law of the operator's country decides, and the platform does not know it. An invoice holds no data of a customer; it has the name of the tenant, which can be that of a person. That holds after an erasure too: an invoice is a record of the operator's own business, and is kept for the same time. The caretaker removes it, after an entry in the platform's ledger that says which one went; one that was not sent yet, or whose entry is not written, is not removed. A month whose time is over gets no invoice again. The entries in the platform's ledger go with the retention of that ledger.

## Who sees what

The tenant sees its own usage, plan and invoices (`usage.read`); the operator sees all of them (`platform.tenants.read`). Nobody sees another's: a tenant's route has no field for a tenant. What models cost is in the operator's view of the usage, and in no answer about the tenant's plan.

## What is known to be missing

- Several servers can together be over a limit by what runs in ten seconds, a call by the step that goes on.
- A clock that is wrong by less than three days closes a month by as much too early. One that gains less than three days from round to round takes the kept time along with it, as far as it goes: a round looks at the last step and not at the whole way.
- One person confirms a day, not two, and the clock of the server that answers has to agree. Whoever can set that clock as well can close months.
- On a platform where no person ever did anything, one clock that stays wrong for more than the first day is believed. What was counted there was written by the same clock.
- What could not be written to the ledger is free: a sound, the last stretch of a call. It is in the log.
- A sound that was counted before a stop is counted although its text never came; said again it is another one.
- A caller who puts the telephone aside is counted until silence ends the call, and once for at most five minutes when the news of the end comes late.
- The check of an export proves what the ledger says. That a turn was of use to somebody it cannot prove.

## Left for later

Part B gives a trial a plan, which needs nothing new here. A plan that stops when the count cannot be read is thinkable for it, and was not built.
