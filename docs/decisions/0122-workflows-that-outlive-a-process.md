# 0122 — Workflows: a run that outlives the process, and is no way around a guard

Date: 2026-12-31. Work package: WP17, part B. Written before the code; what the build changes is changed here.

**The gap.** Packs describe workflows ([0032](0032-pack-format-and-its-validator.md)), and the runtime uses one as a route to its first action ([0040](0040-strategies-and-autonomy.md)). Nothing steps through one, nothing waits longer than a session, and nobody can be asked for an approval before an action is requested.

**In one sentence.** A *run* is one record in the tenant's store, changed only over the version that was read; it decides which step comes next, and everything a step does goes through the gate and the action gateway as if there were no workflow.

## The steps, and format 3

| Step | Needs | May | What it does |
| --- | --- | --- | --- |
| `ask` (in format 2: `collect`) | `slots`, `next` | `text` | asks the customer for each value |
| `action` | `action`, `arguments`, `next`, `onFailure` | `text` | requests one action |
| `approval` | `covers`, `within`, `next`, `onRefused`, `onExpired` | `text` | a member of staff decides on the action step it covers |
| `wait` | `within`, `next` | `event` with `onExpired`, `text` | goes on when the time is over; with `event`, goes on when that has come, and takes `onExpired` when it has not come in time |
| `notify` | `action`, `arguments`, `next` | | requests an action that only tells the customer something |
| `branch` | `cases`, `next` | | takes the first case that holds, else `next` |
| `say`, `handoff`, `end` | as in format 2 | | as in format 2 |

- **The number.** The loader reads formats 2 and 3. A pack that uses a new step or field has to say 3. An older loader refuses 3 by the number, as 0032 demands, before it judges anything else; it never runs half of a workflow. A pack that stays at 2 loads as before, with its signature. Its workflows are now followed step by step, which is what they always said.
- **Tenants** write workflows in their overlay: `workflows.add`, with ids that begin with `x-`, and `workflows.disable`. There is no new kind of change: an overlay already takes effect by a second person (`pack.overlay.activate`), is checked over the whole pack and is part of a bundle. A workflow of the pack cannot be edited, only disabled and replaced by another. A node of an earlier version refuses an overlay that has `workflows`, and with it serves that tenant nothing: propose the first one when every node is new.
- **`branch`** compares one value of an earlier step (`from`) by `eq`, `in`, `lt`, `lte`, `gt` or `gte` with fixed values. No text is searched, no model is asked. **A comparison that cannot be made is not false.** A value that is missing, masked or of another type ends the run as failed, for staff. Otherwise "above 1,000 needs an approval" would let through what it could not read. An amount the customer gave is kept as a decimal text, and compared as the number it is; one with more digits than a number holds cannot be compared.
- **`notify`** may name only an action the pack marks with `notifies`. The loader takes the mark only on a write of the lowest risk that has a slot bound to `customer.id`, so the recipient is never a value somebody gave. The web channel cannot reach a customer who is not there, so there is no other way to notify. A notification that fails, or that policy wants confirmed, is on record as not sent, and the run goes on.
- **Checked at load**, beside what 0032 checks: what an approval covers is an action step that can be reached from its `next`; no way from its `onRefused` or `onExpired` comes to that step, or to another with the same action and the same values, without another approval of it (every way of the graph counts, also one that no run could take; the same action with *other* values cannot be told from something else that is meant); a workflow is small enough for a run to hold it; every value that step reads is known on every way to the approval; an event is named in one wait only; times are within the bounds below.

## Where a run lives

One document in `runtime.runs`, sealed but for the fields it is found and ordered by (`waitsFor`, `startedAt`, `endedAt`). It holds:

- the workflow *as it was when the run began*, with pack, version and digest;
- the customer's id and language, and the persons the run counts as;
- the step it is at, what it waits for and until when, and each step taken with its time;
- the values the customer gave, and **of a result only what a later step reads**;
- the yes of the customer, the decisions of staff, and the names of the receipts.

It holds **no token**: not the caller's, not that of a confirmation. It does not hold the id of a session either ([0113](0113-where-personal-data-is.md)). When a run ends, its values go, and only how it was handled stays. It also holds the highest level of sign-in at which its customer was there, see below.

- *A stream of events, as for a turn,* was refused: staff have to find what waits for them, and a run is short enough to be written whole.
- *Keeping it in the session* was refused: a session is gone after 24 hours and belongs to one conversation.
- **Only for a customer the platform knows by an id, and who is there themselves.** Nobody else could be asked for a yes later, or found by a request about their data. For others, in safe mode, and where the ceiling does not allow the first action, a workflow stays what it was, a route to that action.

**One owner.** Whoever steps a run, a turn or the worker, takes it with a lease: holder and end, written over the version that was read. Every later write names the version, so an owner that lost the run cannot write to it. The lease only keeps two from working at once. What keeps an action from happening twice is the gateway's record, below.

**Never forgotten.** Before a run is taken or left waiting, a job for the moment at which it must be looked at again is in the queue `runtime.runs`: the end of the lease, or of the wait. After an approval or an event there is one job more, for now. No timer is held in memory. The time stands in the run too, and a job that comes before it ends without doing anything; otherwise every look would leave two jobs behind it. Each job says for which time it was queued. One that finds a run held, and was queued before the run was taken, leaves the rest to the job for the end of the lease; one that comes too early for its own time, because a clock was set back, is queued again. So the jobs neither grow in number while something does not answer, nor is the last one lost. The queue has a lane of its own, so that no turn waits behind a run.

## No action twice

An action step is written in this order: *sending* (step, number of the try, key, digest of the arguments); the request, under the key `run:<run>:<step taken>:<try>`; the outcome together with the next step, in one write.

A process can die between any two of these. Whoever takes the run up finds *sending* and calls `withdraw`, which is new on the port of the action gateway. It closes the key, if nothing was started under it, and says what stands:

| What the gateway has | What `withdraw` does | The run |
| --- | --- | --- |
| nothing | takes the key and settles it as not carried out | sends once more, under a new key |
| received, or waits for a confirmation | settles it as not carried out, over the version it read | the same |
| settled | nothing | takes that outcome. This is the death between the action and the write |
| executing, or settled as "not known" | nothing | waits until staff have recorded what they found ([0057](0057-second-person-and-interrupted-writes.md)). It is never sent again |

- **Why this is safe.** The gateway starts an action only after it has moved the record of the key to `executing` over the version it read. A key that was closed cannot be moved. So a node that was only slow, and sends or goes on later, is refused; the second request does not depend on the first node being dead. It closes, for runs, the gap that the guide of the runtime names for turns.
- *Sending again under the same key* was refused: a record that was received and never started answers every repetition with a conflict, and the run would stop for no reason.
- At most three tries. A step that began *sending* more than 24 hours ago is not closed and sent again, because the gateway forgets a key after 7 days: without a settled outcome it counts as not known. The exception is a question of the gateway to the customer that nobody answered: a yes takes that wait out of the run before it is sent, so while it stands nothing was started, whatever the gateway has forgotten since. Such a run has expired.
- `withdraw` writes a receipt that says that nothing was carried out. It removes the question of a confirmation, so staff do not go on seeing one that can no longer be answered.
- **What was carried out stays carried out.** When a value of the result is too large to keep, or the run has no room for it, the step is settled all the same, with its receipt, and it is noted that something was not kept (`notKept`). A later step that reads it ends the run, as with every value that is not there. A request is sent only while there is room to write what comes of it, and the end of a run is always written.
- **A read** that was cut off while it ran is sent again under a new key: it changes nothing, and no member of staff can look up how it ended.
- **What this does not promise.** When the process dies while the tenant's system works, nobody here knows whether it acted. The run then stops, visibly, until a person has looked. That is the price of never sending twice.

**A turn that is taken up again** does not step a run. It tells where the run stands and leaves it to the job. As before, it leaves no question open; a question of the run is asked again.

## With the customer, and without

The gate (`gate.ts`) stays the only file that reaches the gateway. It asks the same questions for a run as for a turn, as things stand at that moment.

| | In a turn of the customer | With nobody there |
| --- | --- | --- |
| principal | that of the turn, for this one request | none |
| level of sign-in | that of the turn | `identified`: known, and not signed in now. The level of the day the run began is not used |
| actor | the agent, for the customer | the same |
| channel, session | those of the turn | `workflow`, and a session of the run's own |

A rule that asks for a sign-in, a channel or a level therefore does not hold for a run with nobody there. That is meant.

**The assent rule of 0040 holds.** A write needs the customer's yes, in person, to the action with its values. The yes is kept in the run as a digest of the action, its version and the arguments. If the step is reached in a turn, it is shown there. If an approval covers it, it is shown *before* staff are asked: nobody approves what the customer has not confirmed. The gate compares the digest immediately before it sends. A yes to anything else is none.

**What needs the customer waits for the customer.** When the gateway answers, with nobody there,
- *a confirmation by the customer*: the request is withdrawn, and its token is kept nowhere. A write that is always asked about (`confirmation: 'always'`, high or critical risk) is not even sent;
- *a step-up*, or `credential_missing` because the system wants the call to run as the caller:

the run waits for the customer, 7 days at most once it is under way, and the step is requested anew in their next turn, with their token, their level and the gateway's own question. If the call still cannot run as them, it has failed. A step-up is asked of them once in person, and has failed when it is asked for again after that.

So **an approval by staff never replaces the customer's confirmation**, and most writes of the packs that ship are always asked about: after the approval the customer has to come back and say yes. *Letting the yes from before the approval stand for the gateway's confirmation* was refused: it would be a confirmation without its token, its time limit and its session, and the workflow a way around it.

**A second person asked for by policy** (dual control) is asked at the gateway, as for every action, and the run waits for that answer until its time is over; then the request is withdrawn and has failed. An approval in the workflow does not stand for it either.

**Other refusals** (denied, escalated, declined by a second person, no consent, no binding, a ceiling) are `onFailure`. A *no* of the customer is not: it ends the run as cancelled, because `onFailure` of most workflows hands over to staff, and nobody who said no wants that. When consent cannot be read, nothing is sent and the run looks again later. The run is never the reason that a request is asked about less.

**No model.** None chooses a step, a value or a branch. Requests are made at the lowest level of the action, never at L4. Mandates, which 0040 expected here, stay unbuilt: the plan has them in WP22, and nothing in this part needs one.

## Approval

- **What** is decided on is the covered action with its values, by the digest the customer said yes to. Staff see both, and send the digest with their answer. If the action has another version when it is to be sent, both yeses are void, and the step has failed.
- **Who**: a member of staff with `actions.confirm`, who is none of the persons the run counts as, nor the person behind any of these. In a run with several approvals each is another person.
- **How long**: `within`, from one minute to 30 days. A yes counts only if it was written before the end. Afterwards the run takes `onExpired`. No answer is never a yes.
- **Order**: the decision is in the ledger before it is in the run, and the run names that record. A decision the run does not name took no effect.
- A yes is refused while the tenant is stopped or in safe mode. A no is taken at any time.

*Using the changes with a second person of the policy module* was refused: those are changes of the configuration, with other permissions, and would show a customer's values to whoever approves rules.

## Waiting, events, and what the customer is told

- An event has a name and nothing else, so no content comes in unchecked. A member of staff with `conversations.handle` reports it for one run. The tenant's own system cannot yet: no endpoint takes an API key, and opening one is not part of this package. An event that comes before its wait is kept; one the workflow does not name is refused.
- What a run says while nobody is there is kept, and stands before the next answer in any conversation of that customer, as for an interrupted turn. An open question of a run that is under way follows that answer, if no other question is open.
- **At a lower level of sign-in nothing of a run is shown.** The same customer id can come at different levels: a tenant can have an issuer whose customers are only `identified` beside one whose customers are `authenticated`, and a step-up lasts as long as its token. Below the highest level at which the customer was there for the run, neither its question with the values nor what it had to say is shown, also in the conversation in which it was asked. The first answer of a conversation then says that something waits and that they have to sign in as they did. What waits is not lost by it.
- A message that does not answer the question of a run ends the run, if nothing outside the conversation has happened yet (no approval asked, no wait, nothing sent). Otherwise the run goes on waiting. For the same reason the question of a run for which nothing has happened yet is open for 15 minutes, like every question of a conversation: then the run ends, and nothing is said. A transfer somebody left at its first question does not come back a week later in a conversation about something else. "Cancel" as the answer to its question ends it.

## When something changes

- **The pack or the overlay changes**: a run goes on with the steps it began with. Everything a step meets is of now: action, binding, masks, policy, consent, ceilings.
- **The workflow is taken away** (disabled, or an action it needs is disabled, or the pack is no longer installed): its runs end before their next step, and the customer is told. This is how all runs of a faulty workflow are stopped. A registry that does not answer is not that; then the run waits.
- **Kill switch**: `stopped`, no step begins. `safe`, no run begins, and no write, notification or question; reads at L0 pass. Runs are looked at again every few minutes and go on by themselves. Time limits do not stand still meanwhile.
- **Nodes of two versions**, during a rollout: an earlier node does not lease the queue of runs. The question of a run is of a kind it does not know, so a customer who answers there gets a failed turn, and nothing is sent.
- **A tenant out of service**: nothing is stepped until it is back.
- **Limits and budgets**: each request counts in the limits of policy as every other does. A run calls no model, so it has no part in a budget for models.
- **Consent** is asked for before every action, not at the start only. When it is withdrawn, the next one fails.

## Personal data

- **Given out and erased** with the conversations. An index names the runs of a person, written before the run. An erasure deletes the run whatever it waits for; whoever steps it finds that at the next write and stops. A run takes an erasure stamp each time it is taken and hands it to the gateway with each request. An action that is on its way is not called back.
- **Retention**: a new rule, `workflows`, removes runs that have ended. Open ones end by their own limits. Without a schedule nothing is removed, as before.
- **The archive** takes the runs along. The index and the jobs stay behind.
- **Evidence**: the ledger has `runtime.run.started` (workflow, version, digest), `.assented`, `.approval.asked`, `.approval.decided`, `.approval.expired`, `.event`, `.ended`, without values. Every action has its receipt, whose idempotency key names the run.

## What staff see and may do

| | Permission |
| --- | --- |
| list runs, and look at one: its steps, what it waits for, its receipts | `conversations.read`, `actions.confirm` or `audit.read`; values are masked without `actions.confirm`, and each look is recorded |
| decide on an approval | `actions.confirm` |
| report an event, end a run with a reason | `conversations.handle` |

Nobody can skip a step, change a value or move a run. Ending one calls nothing back. What was decided or reported is shown as waiting for nobody, also before the run has gone on. Where the action is no longer the one the customer said yes to, the approval is shown as changed: the console offers no decision, and one that is sent all the same does not get the action carried out. In the console: a screen with what waits for an approval first. A workflow is written as the JSON of the overlay; an editor for it was not asked for. A queue of people is part C: until then `handoff` ends the run with the name of the queue, as today.

## Bounds

64 steps in a workflow; 200 steps taken by a run, since a workflow may go back; 16 at one go, the rest by a job; 90 days for a run and for one wait; 7 days for an answer of the customer to a run that is under way, and 15 minutes to another; 5 open runs of one customer; 96 K characters for a run, of which its workflow may take 32 K and what it has to say 16 K (the last of it is kept); 4 K for one value. A larger workflow is refused by the loader, and by the runtime before anything of a run is written. A value that is too large is not kept. What else goes beyond ends the run as failed, and says so.

## Limits

- A run whose outcome is not known waits for a person, 7 days at most, and then ends as not known. If staff recorded the outcome, there is no result: a later step that reads one ends the run as failed.
- The step `handoff` opens a case where the tenant has named queues ([0123](0123-a-person-takes-over.md)). Elsewhere the run ends there, and the customer is told that nobody was told.
- An event is reported by a person. A tenant's system has no way in for it.
- The customer hears of an approval only when they write again, unless the workflow notifies them through an action. No pack that ships has such an action. The generic pack ships a workflow with an approval, `stop-delivery`, and is a pack of format 3 for it.
- The customer can end a run only while it asks them something. Otherwise staff do.
- A node suspended for longer than the gateway keeps its records (7 days) could still send an old request. Nothing here sees that.
- **An approval protects the run and not the action.** The same action can still be asked for by its own route, without the workflow. Where a second person is always needed, that is a rule of policy (dual control), which holds on every way.
- A `notify` step is sent without the customer's yes. The mark `notifies` is what allows that, so it belongs on nothing that changes something.
- What was approved is an action with its values, not what the tenant's system makes of it.
