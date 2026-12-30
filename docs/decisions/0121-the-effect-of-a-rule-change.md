# 0121 — The effect of a rule change on past requests, seen before it is approved

Date: 2026-12-30. Work package: WP17, part A. How to use it: the guides [Policy](../guides/policy.md) and [Control plane and console](../guides/control-plane.md).

**The gap.** Whoever approved a rule set saw two texts beside each other. What it would have done to the requests of the last weeks, nobody could say: a receipt holds a digest of the arguments, on purpose, and no value a rule reads.

**What is kept.** One entry for each first decision on a request, in the group `policy.facts`, named by the receipt. It holds what a field of a rule can read, and only that:

| Field of a rule | Kept as |
| --- | --- |
| `customer.id`, `actor.id`, `actor.onBehalfOf.id`, `channel.address` | the keyed digest by which the ledger names a person ([0117](0117-sealed-at-rest.md)) |
| `session.id` | the name of the session, as in the receipt ([0113](0113-where-personal-data-is.md)) |
| `customer.authLevel`, kinds, `action.*`, `strategy.level`, the time | as they were at the decision, so a later version of the action changes nothing |
| `args.*` of the types number, integer, boolean, date, datetime, enum, amount | the value, if its class is `public`, `internal` or not stated |
| the quantity of the action: its first argument of the type amount, which is what the limits count | the value, also under a class of a pack's own, because the counters of the limits hold it already. Not where the class is `personal`, `sensitive` or `secret` |
| every other argument, all texts and what names the customer among them, and `context.*` | the *name* only, as "not kept" |

- *Another amount under a class of a pack's own*, such as an income, savings or debts, is kept by name only. No limit counts it, so nothing would be gained that weighs more than the figure itself. A rule that reads it, or a rule set that takes its quantity from it (`amount.field`), cannot be tried on the past, and the effect names the argument.
- *Keeping the arguments whole and sealed* was refused. The free text a customer wrote would lie in one more place for months, to answer a question about rules that seldom read it.
- *Keeping them in the receipt* was refused: a ledger cannot erase.
- An entry lives 90 days at most, less with the retention rule `decision-facts`. It goes with an erasure, is given out on request, goes into the archive of the tenant, and is sealed like every value of the store.
- Its key begins with the day and the name of the person, so an erasure lists at most 92 days for two names and there is no index that could be lost.

**When keeping fails, the request goes on.** The gateway hands the facts over once the outcome is there and waits for nothing. They guard nothing: they are the memory of a decision that was made and has its receipt. A request that failed because its memory could not be kept would turn an aid for staff into an outage for customers. At most 500 writes are under way on a node; what comes beyond that is dropped. A loss is not silent: the receipt is there without facts, and every effect counts it among what cannot be told. A stopping server waits for what is under way. An erasure stamp is asked after the write, and a write that lost is taken back.

**The history is the ledger's.** The effect walks through the receipts that carry a decision and looks for the facts to each, not the other way round. So a request without facts is seen, whether it is older than this feature, erased, purged or lost. An answer to a confirmation is not a request of its own and is not counted: the second look at a request, minutes later, can differ by the level of sign-in or by the hour, and the effect does not say so.

**The real evaluator.** The rules run through `matchRules`, `evaluateRules`' own resolution, `checkCeilings`, the weighing of the velocity limits and `decisionOf`, all of the policy package, and through what the gateway adds to an allow. Two rule sets are compared: the one in force and the proposed one, both over the past. What was really decided then is not compared: between then and now the rules may have changed more than once, and the question is what *this* change does.

**Same, different, cannot be told.**
- A field that was not kept reads as a value of its own. The three-valued logic of the evaluator then does the work: a condition that is true or false in spite of it is certain. One that is unknown *because* of it may be true, false or unknown, and all three are followed. The same condition in both rule sets has the same answer in both, so an untouched rule on a free text does not hide what else changed.
- *Same*: the same in every case that is possible. *Different*: one pair of answers only, and they differ; it is named with the rules on both sides. Everything else *cannot be told*, with the reason: no facts, an argument that was not kept (by name), or a limit whose count is not known.
- A request whose facts are missing is never counted as same, also where that could be proven. The number of these is shown first.
- Different means a different answer for the customer: the effect, the level of sign-in, a second person, the queue. Another wording, reason or time to answer is not counted.

**Velocity limits are counted again.** The requests run in order, twice: once under each rule set, each with a count of its own in memory. The counters of the store are neither read nor written. A request of which it is not known whether it took a place counts as "perhaps": the limit is asked without all of these and with them, and only if both say the same is the answer used. So one unknown request can make later ones of the same person unknown, where the limit is tight. What lies before the first record that was read is unknown in number. It is one and the same unknown on both sides only where nothing decides otherwise there: the same rules, and the same limits as a whole over the same quantity. A limit that differs for one action alone decides who took a place in another limit that counts several, so then the two are two unknowns. A limit is only answered where its period is covered by what was read, or where what is known already stops the request. To have that, the reading goes back by the longest period of a limit before the first request that is reported.

**Bounds.** 30 days unless asked otherwise, 90 at most. The newest 5,000 requests of the period; 40,000 records of the ledger; 5 seconds of reading and 5 of replay. The work gives way to other requests every few milliseconds. One at a time for a tenant, two on a node; more is refused with "too many". Who was refused has a place kept for 15 seconds, in the order of asking, before a tenant that just had one: two tenants cannot keep both places from the others. Only what belongs to a request that was found is held in memory: at most 40,000, which was measured as about 45 MB for one effect. Whether there is a history at all is asked each time a change is opened, so that question looks at 5,000 records and one second at most; where it finds no request there and not the end either, an effect is asked for. Whatever cuts it, the answer says from when on it covers, and how many requests were read and not looked at.

**No trace but its own record.** It calls no action and no model, reserves nothing, writes no receipt. It writes `policy.effect.made` to the ledger, with counts, and keeps its result for 24 hours in `policy.effects`, so that the approver sees what was made.

**Bound to the change.** An effect is kept under the digest of the proposed rule set and that of the rules in force. When either is another, it is not found, and has to be made again. Approving a rule set without one is refused, with break-glass too: it takes seconds, and in an emergency the switches stop a tenant at once. 
- **An approval rests on 30 days or more**, or on a shorter period when nothing was decided in the rest of the 30. Otherwise whoever asks could show the approver a quiet day. A shorter one is a look: it says so (`forApproval`), is on the ledger, is not kept and takes the place of none that counts. An effect over 30 days that a bound cut short is enough, because it says from when on it covers and why.
- The only way without: no decision is on record for the last 90 days. Then the ledger says so (`policy.effect.no_history`): that an approval was asked for and that there was nothing to try the rules on. It is written before the approval stands, which may still fail; that it was given is said by `approval.approved` alone. Where the search finds none and has not seen the whole of that time, because of its bounds, a purge or a gap, there may have been some, and the effect is asked for.
- The condition stands with the kind of change, not in a route. A bundle and a connected system, which carry rules as one part of many, ask the same question.
- *Restoring a tenant* by the operator does not ask it. It brings back what the tenant had, two people of the operator decide it, and they may not read what the tenant's customers asked for.
- *The first rule set* of a tenant replaces nothing.

**Where this departs from the plan of the work package**: nothing of its six points. It adds that the same unknown is one unknown in both rule sets; without that, one rule about a free text would make every request unknowable.

**In the console** the rules in force are rows, and the JSON is the same content: the editor changes members of the JSON and keeps what it has no field for. It decides nothing about what is valid; the server's check says so, with a path that names the row. The fields and operators it offers are a list of its own, since a browser cannot load the policy module; a test holds the two against each other. A row nobody touched is stored exactly as it was. Blank lines are dropped where somebody types them, and nowhere else: an empty text in a list is a value.

**People are named in two ways.** A tenant that got keys later has facts under the plain digest and, from then on, under the keyed one ([0117](0117-sealed-at-rest.md)). A rule about a person is asked with both names. For the limits the receipt says who the customer was, and the memory is given the name of today, so one person is counted as one. A memory whose name fits nobody in the receipt counts as none.

**Limits.** The messages of that check are in English in both languages. Rules about texts cannot be tried on the past. History from before this version has no facts. A request that was refused before policy was asked is in no effect. The past is not the future: customers who are refused ask again, and that is not simulated. Moments are those of the decision to the millisecond: at the very edge of a period the count can differ by one.
