# 0123 — A person takes over: the queue, the summary, and who speaks when

Date: 2026-12-31. Work package: WP17, part C. Written before the code; what the build changes is changed here.

**The gap.** The gateway answers `escalated`, a workflow ends in `handoff`, and the customer reads "This was passed to a member of staff". Nobody receives it. Staff who would like to help cannot see what was said, because no text of a conversation is kept ([0047](0047-what-a-session-keeps.md)), and have no way to answer.

**In one sentence.** A *case* is a stream of events in the tenant's store; whoever wants to change it adds the next event over the one they saw; while a person has the case, what the customer writes goes to the case and the assistant says nothing.

## Off until the tenant names its queues

The settings (`runtime.handoff`) name up to 20 queues: name, title in the tenant's languages, and, where wanted, opening hours by weekday in the tenant's time zone. One of them is the default. They take effect by a change that a second person approves ([0061](0061-which-changes-need-a-second-person.md)), because the first queue begins the keeping of what customers write. The change says so in plain words, in English and Arabic: which text is kept, and for how long. The words are part of what is approved, so a change without them, or with others, is refused. `tenant.manage` asks, `privacy.manage` approves, and it is applied only over the version that was seen. *One person, as for the settings of a channel*, was refused: nobody should find out later that conversations are being kept.

- **Without queues nothing is kept and nobody is told**, and the answer then says so. "This was passed to a member of staff" was not true. It becomes: a member of staff has to decide this, nothing was carried out, nobody was told by this message, please get in touch. A workflow keeps the words of its pack for the step, and the same sentence follows them.
- **A queue is a name.** Packs, rules and workflows name one. A name the tenant does not serve, and no name at all, go to the default queue, and the case holds the name that was asked for. A case is never lost over a name.
- **An earlier version of the server knows no case**, and its assistant would talk into one. The first queue is to be named when every node is new. The guide says so, as for the first workflow of a tenant.
- Taking a queue away stops new cases for it. Those that are open go on to their end.

## What opens a case

| | The reason on the case |
| --- | --- |
| policy or a limit answered `escalate`, in a turn or in a run | `policy`, with the receipt |
| a run came to its step `handoff`, with the customer there or not | `workflow`, with the run |
| the customer asked for a person | `asked` |

- **Asking for a person.** The packs have an action for it in the tenant's own system. A pack of format 3 may mark that action with `handsOver: "<queue>"`. Where the tenant has queues here, the message opens a case and that action is not requested; where it has none, the action is what it was. Opening a case changes nothing in a business system, so it needs no binding, no policy and no confirmation when a rule of a pack placed the message. When only patterns or a model did, the customer is asked first. So no autonomy ceiling, no missing consent and no safe mode stands in the way of a person. When the case cannot be kept, the answer is a failure and says that nobody has it. As a step of a workflow the action is requested as any other; the step for a person is `handoff`.
- **One open case for a customer**, by a pointer that can be made only once. What would open another is added to the one there is. For somebody who has not signed in, it is one for the conversation.
- The id of a case is made from the turn, or from the run and the place of its step. So a turn that is taken up again, and a run that stops between the case and its own next state, find the case they began and open no second one. Unlike a write, opening is therefore repeated.
- A notice of a workflow that policy escalates opens none: the run goes the way of a failed step, and the customer hears of neither.
- **What the customer is told is said after the case is there.** When it cannot be kept, or no place is left, they are told that nobody has it.

## Where it lives

- **The stream decides** (`runtime.case.<id>`): `opened`, `line`, `taken`, `released`, `closed` and a few more. Every append names the last event that was seen. Of two people who take a case at once, on one node or on two, one gets it and the other is told. A message of the customer cannot fall behind the end of a case: the append fails, the turn reads again, and the assistant has the message.
- **A document finds it** (`runtime.cases`): one small record with what a list shows, sealed but for `state`, `queue`, `since` and `endedAt`. It is made from the stream and never decides. A job is queued before each append, so a record that a stopped process left behind is put right, and an older one is never written over a newer.
- *One document for all of it, as for a run*, was refused: a case grows with the conversation, a list would read all of them whole, and customer and staff write at the same time.
- *Leaving it in the session* was refused: a session ends after 24 hours, and staff must find what waits.
- **Names, not secrets.** A case names the session by its name and never by its id ([0113](0113-where-personal-data-is.md)). It holds no token.

## The way of a case

The times of a case are fixed when it is opened: a change of the settings moves no case that is open.

| From | By | To |
| --- | --- | --- |
| `waiting` | a member of staff takes it | `taken` |
| `taken` | they put it back, into this queue or another, with a note | `waiting`, at the place it had |
| `taken` | they did nothing for 15 minutes while a message of the customer stood unanswered | `waiting`, at the place it had |
| `taken` | they end it (`solved`), or give it back to the assistant (`to_assistant`) | `closed` |
| `waiting`, `taken` | the customer leaves it | `closed` (`left`) |
| `waiting` | nobody took it in time | `closed` (`nobody`) |
| `taken` | the customer did not answer for 24 hours | `closed` (`silent`) |
| `waiting`, `taken` | it has been open for 30 days | `closed` (`too_long`) |

- **When the person goes away.** Only what they do for the case counts as being there: a message, a note, or pressing that they are still on it. An open page does not. After the time the job puts the case back, whether they signed off, lost their role or lost their connection. If they answer at that very moment, one of the two events is first, and the other is refused. Nobody can take a case out of somebody's hands before that; 15 minutes is the price.
- "Answered" is no state. Who spoke last is on the case, and lists show it.
- **Who**: staff who signed in themselves, with `conversations.handle`, asked of `identity` at every act. Nobody takes a case of their own: the persons it counts as are kept with it as for a run ([0122](0122-workflows-that-outlive-a-process.md)). Only who has the case may write in it or end it.
- **A role for it.** `conversations.handle` is held today by `operations`, which may also approve actions and stop the tenant. People who answer customers need neither, so there is a new role `desk` with `conversations.handle` and nothing else: not `conversations.read`, with which it would see how the messages of everybody were handled. With it the role also reports what a workflow waits for and ends a run, as whoever handles conversations could before.
- **On the ledger**, before it takes effect: opened, taken, message (its length and what the guards found, no text), put back, closed, left, not taken in time, refused. An event of the case names its record. A record that no event names had no effect.

## Who speaks

**While a case waits, the assistant goes on.** Whoever waits until tomorrow can still ask it something. Every message and every answer meanwhile is added to the case too, and the answer ends with where the case stands.

**While a person has it, the assistant is silent**, in every conversation of that customer. The turn is a turn as always, with its record, its key against doubles and its place in the session; it adds the message to the case and does nothing else. No route, no model, no action, no document.

- *Its status is new*: `with_person`, with an empty text. Counting such turns as handed off would have made the share of the figures meaningless.
- **Nothing that waited can be answered there.** With the first message, the open question of the session is closed and a confirmation is declined at the gateway, as at every other end that leaves nothing open. A press on an older card is told that nothing was changed. A typed yes is a message to a person and assent to nothing.
- **What a guard would refuse, a person may read.** A message that looks like an attempt at the instructions is no danger to a person, so it is added and marked, and no model is ever given it. Card numbers and secrets are taken out as always.
- **A message that may not have arrived is not called delivered.** When the store fails in between, the turn looks whether the line is there. The customer reads that it did not reach the person, or that this is not known.
- An answer that was under way when the person took over still arrives, because it may tell of something that was carried out. It is on the case after the taking.
- A run goes on by its own rules: it has the yes it needs. What it has to say and to ask waits until the assistant is back. The person sees which runs are open.
- **The assistant comes back** with the end of the case, for whatever reason, and the customer is told that it is the automated assistant again. It knows nothing of what the person wrote: no line of a person is evidence, an instruction or a value to it.

**The customer is told**, by fixed texts of the engine in both languages:
- at the opening, that the request is in the queue, by its title, and that nobody has taken it yet. With opening hours: that nobody is there now, and when that changes by the hours that are set;
- while they wait, how many cases of the queue have waited longer, up to 50. **No time is promised**: nobody knows it;
- that a person answers from here on, and later that the assistant does;
- that the case went back into the queue because nobody answered;
- at the end without anybody, that nobody took it, that nothing was done with it by staff, and that they can ask again;
- that they can leave at any time. The way out is a press, there as long as a case is open. It closes what waited for an answer too. Only the customer in person leaves; whoever speaks for them is refused, and what they write is marked.

## How a message reaches the customer

Nothing assumes a browser that is open.

- **Every line for the customer stays with the case until it was fetched**, also after the case has ended. A turn's answer brings what is there (`handoff` in the response: where the case stands, the messages with their ids, and the way out). It counts as told once that answer was given back, as for what a run had to say.
- **A client that waits asks** `POST /v1/chat/messages` with its session, and with the last id it has. Only that next question marks a message as fetched, so a lost answer loses nothing. The server says when to ask again: about 4 seconds while a person has the case, 15 while it waits. Each question counts as a request of the customer and of the tenant, whose limits are to be set with that in mind. `/v1/disclosure` says with `people` whether anybody answers at all, so that a client of a tenant without queues never asks. *A stream that stays open* was refused: each would hold a place on a node for hours.
- **A channel that can send by itself** has the port `OutboundPort` of the kernel: `send(scope, to, message)`, with the id of the message. A job calls it, tries again five times at most, and leaves the message for the next answer when it cannot be sent. What was written after it then waits behind it, so that nothing arrives in another order than it was written. Nothing goes out above the lowest level at which the customer was there since the case was opened from that conversation. If a process dies after sending, the message is sent again with the same id; a channel that cannot tell doubles apart may show it twice. No channel that ships has the port. The tests have one, with nobody asking for messages.
- We say *fetched* or *sent*, never *read*.

**The level of sign-in.** A case has the highest level at which its customer was there in any of its lines. A message of staff has the level of the case when it was written. In a conversation below that it is not shown and not sent; the customer reads that an answer waits and that they have to sign in as they did. So it is not left to a person to know what they may say to whom. A customer at a lower level can still write; the line says so, and the person sees that they are not being read yet.

What became of the case (taken, put back, ended) is no secret of a level and does not wait behind such a message, or the customer would go on believing that a person answers them. What a person wrote after the message in the same case does wait. A message holds back nothing of another case: a customer who never came back for the answer of an earlier one is answered in the next.

The order is then this. Within a case, what people wrote arrives as it was written; only what became of the case may come before a message that waits. What waited of an earlier case arrives once the customer has signed in as they did, after what they already have of a later one. Where both are new to them, the earlier case comes first.

Whatever goes past a message that waits is marked with that before it is given (`passed`), so that naming it later does not count the message as fetched. If the mark cannot be written, it waits too. The mark is no more than that: a lost answer loses nothing, whether the client then names a message or none, and neither does a turn that stops between the mark and its answer. The price is that something can be given twice: when an answer was lost and the customer then signs in as they did, a message may come again with the same id, until the client names it. So a client shows each id once, and names the last message that it was given even if it had it before.

Signing in begins another conversation. A case that was opened before it stays with the old one.

## What the person sees

**The conversation.** With queues, the kept answer of each turn (`runtime.results`) also holds the customer's message as the way in left it, the level, and what the gateway did in that turn. Nothing new is kept elsewhere, for no longer than before: 24 hours at most. When a case opens, the last 20 exchanges go into it. If there were more, or some are from before queues were named, the case says that something is missing. *Beginning with the message that opened the case* was refused: the customer would have to say everything again. *Keeping every conversation for good* was refused: no need for it was named.

**The summary, from facts.** Asked: the customer's own last words, cut. Done, refused with the reason, failed, not known: the actions with their receipts, from the outcome each turn recorded. Open: the last question of the assistant, when it was not answered. Why there is a case. The runs under way stand beside it, as they are now. It is a list of fields, which the console words in the reader's language, and it is as of its opening. An outcome that nobody knows is listed as not known.

**Worded by a model, as an extra.** Only where the deployment lets a model word answers at all, and not in safe mode. A job asks once, after the opening, so that no turn waits. The model gets the facts and the lines with every piece that has the form of personal data, and the name the customer is known by here, replaced by its kind before the gateway sees them, whatever the tenant set for the gateway. A name in free text has no form to find it by. A line that reads as an instruction is left out, and then the text says that it is not complete. What comes back must pass the check of figures, names and dates against those facts ([0042](0042-grounding-verifier.md)). Otherwise there is none. It stands beside the facts, never in their place, and is marked as made by a machine. The ledger says that there is one, or why there is none, and which model wrote it. An examination of a model says nothing of these texts: it is about answers to customers.

**Suggested answers.** At a press, up to three for the last message of the customer: an approved answer, and passages of documents, each with its source. Only public documents are looked in, because the text is meant for the customer. A model writes none. One that is longer than a message is left out, because a part of it may lack its exception. A suggestion is put into the field, where the person changes and sends it or does not. Nothing sends it by itself. The ledger has which one it was and whether it was changed, which the platform compares itself.

**Who sees what**

| | Text of the conversation, customer |
| --- | --- |
| who has the case | in clear, as far as it was not masked or taken out before |
| anybody else with `conversations.handle`, `conversations.read` or `audit.read` | masked, also after the case has ended |

Lists show queue, reason, state, times and actions, and no customer. Opening a case is on the ledger with its id. While a person has it, the record of taking it and of its end say from when to when they saw it; that the page asks for new lines is not recorded each time.

**The page.** The console shows the lists, and one case in their place. It asks for what is new only for whoever has the case, every 4 seconds, and names the last event it has, so that it is told "nothing" and no line is sent again. Anybody else presses for it, because each of their looks is on record. What is being written stays when something comes, and is shown as not sent when the case went to somebody else meanwhile. The queues are given as JSON, like the other settings.

## What the person writes

- **It comes from the queue's title and is marked as from a person.** The name of an employee is not shown to customers. The ledger has it.
- **Two things are refused**, before anything is kept: something of the form of a secret, and a whole card number. The person is told which, so that they can write it otherwise.
- **Personal data that is not known from this case** (a number of an account, a telephone number, an address of mail) stops the message once. The person is shown the kinds and has to say that it belongs here; that is on the ledger. An unchanged suggestion passes. This finds forms and not names: that a sentence is about somebody else, nobody but its writer can know, and we say so.
- A note is held to the same two refusals. It is for colleagues and is not looked through for other personal data.
- Text only, 2,000 characters. No card, no button, no link that is more than text.
- **No action.** A person who has a case can request nothing, confirm nothing, answer no question of the assistant and change no value of a run. What they do in the tenant's own system they do there, under their own name, and may note it at the end of the case. An action that policy sent to a person is not released by the case. *Letting them ask for it here in the customer's place* was refused: it would need the customer's yes, from somebody who is not the customer.
- A message has a key from its first try, so that pressing twice sends one.

## When something changes

- **Safe mode**: cases go on. A person needs no model. Nothing is worded, and documents are found by their words.
- **Stopped**: nothing is taken in from customers, as before, and nothing of staff goes out. Staff can look, put back and end. Whoever wants people to go on without the assistant uses safe mode. Times do not stand still.
- **A tenant out of service**: nothing happens until it is back.
- **No timer in memory.** Each time above is a job in the queue `runtime.cases`, which has a lane of its own, and stands on the case too. A job that comes early does nothing; one that comes late changes only what is due then.

## Personal data

| Place | Given out | Erased | How long |
| --- | --- | --- | --- |
| `runtime.case.*`, `runtime.cases` | yes, with notes and summary, without who of the staff it was | yes, whatever its state; who has it finds it gone | open: 30 days at most. After the end the text goes after 90 days at the latest, for somebody who has not signed in after 24 hours. The rest goes with the new rule `cases`, which can also shorten the 90 days |
| `runtime.person_cases`, `runtime.open_cases` | they are the way to the rest | yes | as long as what they name |
| `runtime.results`, now with the customer's message | yes | yes | as before |

- The index is written before the case. A turn of the customer takes the erasure stamp first and takes back what lost against an erasure. An act of staff needs none: it is added over the last event that was seen, and a stream that was erased takes nothing more.
- The archive takes the cases along, each with its stream. Index and jobs stay behind. Everything is sealed like the rest; the address of a channel is inside.
- The console says at the note that the customer is given it when they ask for their data.

## Bounds

20 queues; 500 open cases of a tenant, of which 100 at most for people who have not signed in, so that strangers cannot take all places; 10 cases at a time for one person; 300 lines and 256 K characters in a case, of which the last 20 lines are for staff and the end is always written; 50 notes of 1,000 characters each; 3 days of waiting, to be set from 1 hour to 14 days; 15 minutes for an answer, to be set from 5 minutes to 8 hours; 30 days for a case as a whole. 50 reasons. A message that finds no room is refused in words, and not dropped. A case that has all its notes is put back and ended all the same, and whoever does it is told that their note was not kept. The number of open cases is counted before one is opened, so those that arrive together can pass it by a few.

## Limits

- When policy sends something to a person and the case for it cannot be kept, the customer is told that nobody has it. The turn still counts as handed off, in its status and in the figures: policy did send it to a person.
- Customers who have not signed in share one limit of requests for each address, and each question for messages counts. Taking the session as the key was refused: the count is made before anything of a body is read, and anybody can open more sessions.
- No pack sets the retention rule `cases`. Without it the text goes after its time, and the rows without text stay.
- Nobody is called when a case waits: staff have the list open, which looks for new ones every 30 seconds, or they do not know. A case that ended with nobody is counted, and listed for staff.
- Everybody with the permission sees every queue. A queue for some people only needs roles that carry a queue, which do not exist.
- Hours are what was set. No holiday is known, and whether somebody is really there is not claimed.
- A person can write what is wrong, or promise what nobody keeps. The guards read forms, and the ledger says who it was.
- What was said to a person before the assistant is back is unknown to it. The customer may have to repeat it.
- A pushed message can arrive twice. A message in a conversation of the web that nobody opens again is never fetched by somebody who has not signed in.
