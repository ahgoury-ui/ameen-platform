# 0113 — Where personal data is, and how it is given out, erased and purged

Date: 2026-12-29. Work package: WP15, part C. How to use it: the guides [Trust](../guides/trust.md) and [Control plane and console](../guides/control-plane.md).

**The gap.** A request about personal data reached consent and the ledger, and nothing else. Conversations, actions and sessions were neither given out nor erased, and no retention rule touched the records of turns.

**The list.** Every group of the store that can say something about a customer. A test fills a tenant and fails when the store holds a group this page does not name.

| Place | What is in it | Given out | Erased | Kept how long, or why not |
| --- | --- | --- | --- | --- |
| `runtime.sessions` | the open question, what waits, the last answers to be delivered | yes | yes | 24 hours at most |
| `runtime.results` | the last answers of a session; for a tenant with queues also the message of the customer and what the gateway did | yes | yes | 24 hours at most |
| `runtime.turn.*` | the record of each turn: while it runs with the message, afterwards without any text | yes | yes | the rule `transcripts` |
| `runtime.turns` | digests of the keys by which a channel sends a message again | no | no | 24 hours. Without them a message that comes twice would be carried out twice. They name nobody |
| `runtime.case.*` | cases that a person answers ([0123](0123-a-person-takes-over.md)): what the customer wrote and was answered, what staff wrote and noted, what the gateway did. Nothing is there until a tenant names its queues | yes, with the notes, without who of the staff it was | yes, whatever the state of the case | 30 days at most while it is open. The text goes 90 days after the end, for somebody who has not signed in after 24 hours |
| `runtime.cases` | what a list shows of a case: queue, state, times, the customer; no text | yes, with the case | yes | the rule `cases`, which can also take the text sooner |
| `runtime.runs` | runs of workflows ([0122](0122-workflows-that-outlive-a-process.md)): the customer, the values they gave and those a later step reads, what they said yes to, who decided. When a run has ended, no value | yes, without who decided | yes, whatever the run waits for | 90 days at most while it goes on; then the rule `workflows` |
| `runtime.person_cases`, `runtime.open_cases`, `runtime.person_runs`, `runtime.person_open_runs`, `runtime.person_sessions`, `runtime.person_turns`, `actions.persons`, `server.person_sessions` | the index by which the rest is found: a digest of tenant and person | it is the way to the rest | yes | as long as what they name |
| `actions.requests` | each action with its masked result | yes | yes | 7 days |
| `actions.pending` | actions that wait for a yes, with their arguments | yes, without the token | yes | minutes |
| `actions.unfinished` | changes in the tenant's system whose outcome nobody knows | yes | **no**, and the answer says so | until staff have found out. Erasing it would leave a change nobody looks into |
| `server.sessions` | digest of a session of the web channel, digest of its owner, last use, and when somebody agreed to speak ([0125](0125-voice.md)). What was said is in the turns as text, and no sound is anywhere | yes | yes | 24 hours at most |
| `server.whatsapp.people` | somebody who writes by WhatsApp ([0124](0124-whatsapp.md)): their number, when they wrote last, their language, their session here, as whom they signed in while that holds, the question that is open with its values | when they wrote and until when somebody was signed in; the number only to whoever asks by the line, not to a customer who signed in on somebody's telephone | yes | 48 hours after their last message |
| `server.whatsapp.inbox` | messages that came and are not answered yet, with their text, and an answer that waits until its customer signs in again, with a digest of them | the messages, by the line | yes | 26 hours at most; usually seconds |
| `server.whatsapp.seen`, `server.whatsapp.sent` | digests of the ids of messages that came and were sent, with a time and what became of them | the sent ones, without any id | yes | 8 days: as long as the provider may bring a notice again |
| `server.whatsapp.numbers` | which line a number has, where the provider names somebody by an id of its own: two keyed digests | no: it is the way to the rest | yes | 400 days. Without it a number leads to nobody when they ask for their data |
| `server.whatsapp.linked` | on which lines a customer signed in: digests | it is the way to the rest | yes | 50 hours after the sign-in: longer than any record of a line can name the customer |
| `server.whatsapp.signins` | a sign-in that was begun from a link: digests, and the secrets of its exchange | no | yes | 10 minutes |
| `server.whatsapp.busy`, the queue `server.whatsapp.lines` | which line is worked on: digests | no | no | minutes, or until the work is done |
| `server.calls` | a call that goes on ([0126](0126-telephone.md)): the session, what was last heard, said and asked in it, how long it has come to, and as whom somebody signed in, with their name and labels. It is under a keyed digest of the provider's id. The caller's number is in no place at all, and no sound is | of a customer who signed in: when they called and until when they are signed in | yes, and the call ends | until the call ends; two hours at most |
| `server.calls.codes` | as whom the 8 digits sign somebody in, with their name and labels, under a keyed digest of the digits | that digits were shown, and until when | yes | 5 minutes |
| `server.calls.linked` | in which calls a customer signed in and which digits are theirs: digests | it is the way to the rest | yes | an hour longer than either |
| `server.rate` | counters under digests, digests of proofs of spoken words that were used, and digests of sounds that were counted | no | no | minutes, those of the voice two days, a used proof and a counted sound one day; no way back to a person |
| `policy.velocity` | how much of a limit a customer used | yes | **no**, and the answer says so | until the period of the limit is over. Otherwise an erasure would be a way around a limit |
| `policy.facts` | what a rule could read of each decided request, for trying a change of rules on it ([0121](0121-the-effect-of-a-rule-change.md)): numbers, dates and choices by value, the customer and the session by digest, texts by name only | yes | yes | the rule `decision-facts`, and 90 days at most |
| `model.usage` | tokens and cost of each call, by turn | yes | **no**, and the answer says so | the rule `usage`. It holds no text and no name; the way to the person is erased with the index |
| `trust.consent.records` | consent given and withdrawn | yes | yes | the rule `consent` |
| `trust.ledger`, `trust.receipts` | the evidence. Entries and receipts name the customer; no text of a conversation is in them | yes | **no**, and the answer says so | the rule `ledger` |
| `trust.requests` | the requests themselves | yes | **no**, and the answer says so | the rule `requests` |
| `trust.erasures` | that somebody was erased: a digest | no | no | 2 days. It is what keeps running work from undoing an erasure |
| `runtime.resume`, the queues `runtime.runs` and `runtime.cases`, `trust.purge`, `knowledge`, `knowledge.reading` | jobs: ids and digests | no | no | the rule `jobs` |
| `model.cache` | answers under a digest of the prompt, only where the tenant switched it on | no | no | minutes to hours. The prompt was anonymised, and nothing says whose it was |

**`store.keys`** (since [0117](0117-sealed-at-rest.md)) holds the tenant's wrapped keys and nothing about a customer. The store does not show it among what a tenant holds and refuses to read or write it through the storage port, so it is in no list here, in no archive and in no answer to a person; it goes with the tenant.

**Somebody who signed up for a trial** ([0128](0128-a-trial-that-nobody-of-ours-makes.md)) is nobody's customer, and what is kept of them is the operator's. It is in the platform's own data and in none of the trial's:

| Place | What is in it | Found for who asks | Erased | Kept how long |
| --- | --- | --- | --- | --- |
| `control.trials` | one record for each trial: the address, a keyed digest of it, pack, language, plan and times | yes: the operator finds the trial by its address | the address as soon as the trial begins to end, the rest with the trial | as long as the trial, 90 days at most |
| `control.trials.links` | a link that was mailed, under a digest of its code: the address, its digest, pack, language, a digest of the browser's cookie | no: it is gone before anybody could ask | with its time | 30 minutes |
| `control.trials.addresses` | which trial an address has: a keyed digest and an id | it is the way to the rest | yes, first of all | as long as the trial |
| `control.trials.counts` | counters under keyed digests of addresses and networks | no | no | a day |
| `server.trial.sign-in` | in the data of the trial: digests of the words that sign its one person in, and until when | no: nobody's name is there | yes, with the trial | 12 hours at most |

`control.trials.state` holds the ids that have a place and whether sign-up is open, and nobody's address. The letters go to the mail service of the operator, which keeps what it keeps; a directory on one's own computer loses each after about an hour, when the next is written. An answer to somebody who asks is: that there is a trial, since when, until when, and that ending it erases the rest.

**Places that hold nothing about a customer**: `server.calls.settings`, `runtime.switches`, `runtime.handoff`, `runtime.purge`, `model.budget`, `model.settings`, `models.inventory`, `models.reports`, `models.rolled_back`, `models.samples`, `models.samples.parts`, `control.figures`, `control.imports`, `control.bundles`, `control.erased`, `control.metering` (figures of a tenant, and the digests of the calls that were counted last; for the platform the time by which months are closed), `control.plans`, `control.invoices` (for the platform: name of the tenant, figures, amounts; kept for `invoicesKeptMonths`; [0127](0127-what-is-counted-and-what-it-may-cost.md)), `policy.active`, `policy.effects`, `policy.rule-sets`, `packs.overlays`, `packs.overlays.drafts`, `actions.bindings`, `actions.bindings.drafts`, `actions.connectors`, `actions.connectors.drafts`, `connect.plans`, `connect.trials`, `identity.exchanges`, `identity.hosts`, `identity.issuers`, `identity.issuer-slots`, `identity.settings`, `trust.consent.active`, `trust.consent.versions`, `trust.state`, `server.settings`, `server.security_export`, `server.voice`, `server.whatsapp`. **Places about staff**, whose names are part of the evidence of who decided what: `policy.changes`, `policy.break-glass`, `identity.assignments`, `identity.agents`, `identity.api-keys`, `identity.api-key-use`, `connect.drafts`, `server.sessions.ended`, `evidence.packs`. **Written by staff**: `knowledge.sources`, `knowledge.answers`, `knowledge.indexing`, `knowledge.vectors.*` and the originals. Nothing a customer says goes there. A tenant that puts a customer's data into a document has to take the document out.

**Outside the store.** Logs, metrics and traces are made without personal data. A security system that is sent events gets pseudonyms, and what it has it keeps. Backups hold everything until they are replaced: how long that is, is the operator's choice, and after a restore the erasures since the backup have to be carried out again.

**Somebody who has not signed in** is nobody a request could name. Their sessions and answers are gone after 24 hours; the records of their turns go with the rule `transcripts`.

**Whoever writes by WhatsApp** is known by a line, `line:whatsapp:` and a keyed digest of their number, whether they signed in or not. Staff who are given a number look the line up in the console, and a request is made for the line. Turns, cases, consent and the ledger name the line; the number is in none of them.

**Whoever calls and does not sign in** is nobody the platform could name: their number is not kept, so what they said is found by nobody's request, as with somebody who writes in the chat without signing in. It goes with the time limits of the conversation.

**Records name a session and do not hold its id.** The id of a session is a secret. For somebody who has not signed in it is all they have to show, for 24 hours, and staff, an auditor, an archive and a customer's security system read what is recorded. So the ledger, receipts, the records of turns, the usage of models and what waits for staff name a session by a digest that belongs to one tenant (`sessionName` in the kernel, `ses_` and 44 letters).
- *Masking it wherever it is shown* was refused: it was forgotten once already, in the subject of an entry, and a signed record cannot be corrected afterwards.
- A conversation is found by its id as well as by its name. In a pack of evidence the name is masked too, because it would tell what one customer did.
- The id itself is only where a turn runs or waits for an answer: `runtime.turn.*` while the turn runs, `runtime.results` and `actions.pending`. None of these is shown or put into an archive.
- Records from before this change still hold ids. Those sessions are over after 24 hours, and the pack masks them.

**An erasure is not undone by what is under way.**
- *Waiting for everything to stop* would need a lock over all servers. *Erasing twice*, now and later, leaves the time in between and never says when it is done.
- So a person is marked first and looked for afterwards. Whoever keeps something takes a stamp when the work begins, writes the index before the thing, keeps the thing, and asks whether the stamp still holds. If it does not, they take back what they wrote. In whatever order the two run, either the erasure finds the thing or the writer finds the mark.
- A turn takes its stamp when the message arrives, before the session is looked at. What it writes later goes over things the erasure removes: its session, the place made ready for its answer, its record, which is closed. So it cannot be finished.
- A change that is already on its way to the tenant's system is not called back. It gets its receipt.
- The test runs a whole erasure before each call to the store that a turn makes, and looks through the store afterwards.
- While somebody is being erased, for 15 minutes at most if the server stops in between, they are not served.

**Order.** What only counts is looked up first, because it is found by the turns. The conversations come before the actions, so that a running turn has ended when its actions are looked for. The ledger goes last in a purge: it reports on the others.

**Three rules more for a schedule**: `transcripts`, `usage` and `workflows`. As before, nothing is removed for a tenant without a schedule. The rule `memory` in a pack shortens how long a session is kept, and never lengthens it.

**Limits.** Turns from before this version are in no index: they are not given out, and go only with the rule `transcripts`. A server that stops between two writes can leave an index entry that points to nothing until its time is over. A request finds a customer by the identifier of the sign-in; what one person did under two identifiers takes two requests. Whether a reason to keep something holds in a given country is for the tenant's lawyers.
