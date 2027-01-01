# Usage, plans and invoices

What each tenant used is counted from its own signed ledger. A plan, if a tenant has one, says what is included and what happens above it. At the end of a month the count is closed and an invoice is made. Why it is built so: decision [0127](../decisions/0127-what-is-counted-and-what-it-may-cost.md).

**Without a plan nothing changes.** The tenant is counted, and that is all: no limit, no invoice, no notice.

## What one of each is

| In a plan | One is |
|---|---|
| `turns` | a message that the assistant answered, asked back about, asked to confirm or to sign in for, or handed to a person |
| `conversations` | the first such message of a session, and those in the 24 hours after it. A sign-in begins another session, and so another conversation |
| `actions` | a change that was carried out in your system, by its signed receipt. Look-ups are shown and are no measure of a plan |
| `voiceMinutes` | sound that was understood, and answers that were spoken. Seconds are added up over the month, and a minute that was begun is one |
| `callMinutes` | the time of callers on the telephone, from their agreement to the notice to the end of the call, without the time we work on an answer. Added up over the month in the same way |
| `messages.web`, `messages.whatsapp`, `messages.call` | the turns of a channel, and the messages on it that people of the tenant answered |

Not counted: what was refused, turned away or failed; the same message or sound again; a message whose customer had to wait because our server had stopped; sound without words on the web; in a call the keys, the notice and the digits of a sign-in. A month is a calendar month in UTC.

## For a tenant

**Plan and use** in the console, under Rules and limits (`GET /plan`, `GET /plan/periods`): the plan, what is used of it, what the month comes to so far, the closed months and how each invoice stands. A closed month does not change any more. Whatever comes late is in the month after, which says how much of it was late.

Near a limit (at 80 %, or where the plan says) and at it, the ledger gets the entries `metering.limit.near` and `metering.limit.reached`. They show under Audit, and go to your own security system if [Security events](security-export.md) is on.

**When a limit is reached** the plan either charges for more, or takes no *new* request until the month is over. Then customers are told so in their language. They can still answer a question that is open, confirm or cancel, and go on with a person. When `callMinutes` is used up, a caller is told that only a person can be asked for, and any other new request ends the call as soon as nothing is open in it. With several servers a few turns more than the limit can get through, for ten seconds at most, and a call can be over by the step that goes on.

**A person can always be asked for**, on every channel, also with a limit of 0; and so passes what is urgent: what your pack marks so, such as a stolen card, and danger in plain words. That it is "not urgent" is heeded; a word for injury, loss, theft or fraud goes to a person also where it is denied. It goes to your [queue](control-plane.md#answering-customers) and counts as a turn, and nothing else of the message is answered. No model is asked: the rules of your pack have to know the words. Any other message is told how to say it. Without a queue the customer gets what they get without a plan: the action of your pack, with its questions. Only sound on the web is refused once `voiceMinutes` is used up, since somebody has to be paid to hear it; the customer writes instead. The ledger has `runtime.limit.passed` for each.

**No plan touches** erasure and access requests, exports, the archive, the ledger, the switch that stops the assistant, sign-in, roles or approvals.

### Check it yourself

Export the ledger and its public keys as the guide [Trust](trust.md#verifying-an-export-offline) says, then:

```
npm run verify:usage -- shop.jsonl --keys keys.json --ledger tenant/demo-shop --lines
```

It verifies the ledger, counts every month again and compares it with what was stated. `--lines` prints the lines of each invoice, `--json` everything. Exit code 0: all of it is right; 1: something is not; 2: the check could not be made. Of a month whose records retention has removed it says *stated, not counted again*. It says so of the month after as well when its figures cannot be explained without what was removed, for instance a turn of the last evening that was taken off the day after.

## For the operator

Everything is under **Plans and invoices** at the platform's own host.

### Write a plan

A plan is a JSON document. There are four [examples](example-plans/) with **made-up names and amounts**, in `XTS`, the currency code that is kept for tests. The platform has no prices of its own.

| Field | |
|---|---|
| `id`, `title` | short name; the name to show, in `en` and `ar` |
| `edition` | `cloud`, `dedicated` or `private`. It is shown and has no effect of its own |
| `currency`, `fee` | three letters; the amount for each month, as text such as `"99.50"` |
| `features` | of `voice`, `whatsapp` and `calls`: which of them may be switched on |
| `measures` | for each measure above: `included`, and `above`: `"stop"` or `{ "price": "0.10" }`. `actions` and `messages.…` cannot stop, only be charged. What is not named is neither limited nor charged |
| `warnAtPercent` | when the tenant is told. 80 without it |

1. **Add a plan or a version** (`POST /platform/plans`). A second person of the platform decides. A version never changes; the same id again makes the next one.
2. **Give a plan** (`POST /platform/tenants/:id/plan`) with the version, the first month it is for, and the account under which your billing system knows the customer. A second person decides. One month has one plan. Leave the plan out to take it off.

Every server knows within ten seconds. A channel that is on stays on when the new plan does not have it, so that nobody is cut off; **On, but not in the plan** shows it, and what to do is for you and the tenant to agree.

### Invoices

One hour after a month is over the caretaker closes it and makes an invoice for each tenant with a plan. No amount is rounded, and there is no tax: both belong to the system that sends the invoice.

- As delivered, an invoice is `ready` and **nothing is sent**. Take it with **Save as a file**, send it with your own system, and then say what became of it: `accepted`, `paid`, `refused` or `not_known`. One person may, with a reason, and it is on the platform's ledger.
- A system that sends invoices can be put in its place: give `startServer` a `billing`, an implementation of `BillingPort` from the kernel; each of its calls begins with the scope of the platform. Before you use one, run `holdsThePort` in `tools/tests/billing-port.ts` over it. It has to keep one promise above all: the same id twice is one invoice. There is none for a payment company in this repository.
- What the system is given, what you save and what the platform's ledger keeps have the usage and the amounts, and nothing of what models cost you.
- An invoice is looked up before it is sent again. `not_known` means that nobody can say; it is asked again every hour.
- There is no field for a card. An account that looks like the number of a card is refused.

**When a tenant is erased** its month is closed early and its invoice is made first. Invoices stay with the platform: the name of the tenant, figures and amounts, nothing about a customer. How long they are kept is for your accountants to say, for tenants that are there and for those that are gone: set `invoicesKeptMonths` in the [operator's settings](server.md#the-operators-settings), 12 to 360. Without it nothing removes them. One that was not sent yet stays, and the platform's ledger has `billing.invoice.removed` for each that goes. Save what you need as a file before. If the last month could not be closed, the erasure goes on, and the platform's ledger has `platform.tenant.usage_not_settled`.

**What models cost you** is shown beside it for the last closed month. It is your cost, not a price: no plan can name it, and it is not on the page of the tenant's plan. The tenant sees the same calls under Cost, beside its own budget, as before.

### When a clock is wrong

A closed month stays closed, so no single clock may close one. The servers keep a time together that moves with their rounds, and a clock more than **three days** ahead of it is not believed: no month is closed on it, no invoice is made or removed. **Time by which months are closed** shows both, the log has `usage.trouble` with `the clock of this server` in every round, and the platform's ledger has `metering.time.doubted`, once for a day of the kept time.

- **The clock is wrong:** set it right. Nothing else is needed.
- **The clock is right, and no server ran for more than three days, or a backup older than that was brought back:** press **Say which day it is** (`POST /platform/usage/time`). It is taken only when the server that answers has the same day itself. One person may, with a reason; the ledger has `metering.time.confirmed`.

- **A new platform, or the first start of this version:** no month is closed before its time has gone on for a day. If no person did anything at the platform in the three days before, the clock is doubted until somebody says which day it is.

**If months were closed that are not over**, for instance because somebody confirmed a wrong day on a server with a wrong clock, everything now counts in one month far ahead, and a limit that stops turns customers away until then. No tool opens a month again. Two people of the operator repair it with what is there:

1. Set the clock right and say which day it is.
2. **Plans and invoices** shows for the tenant the month that is open. Give it a version of its plan **without `stop`** from that month on (two people, on the ledger of the tenant). Its customers are served again within ten seconds.
3. Say of each invoice of a month that is not over that it is `refused`, with the reason. Your own billing system must not have it, or has to cancel it.
4. Until the calendar has reached the open month, write down the figures of the tenant at each end of a month and bill the differences by hand.
5. In that month give the plan you want from the next one on.

What this cannot do: the closed months keep their figures, the open one holds the use of all the time until then, and its invoice has to be made good by hand. The check of an export stays right, because nothing signed is changed. What the server with the wrong clock itself wrote to a ledger has its date and counts in that month.

## When something does not work

| You see | It means |
|---|---|
| `usage.trouble` in the log, with `limit of …` | the count of a tenant could not be read. Its customers are served meanwhile; decision 0127 says why |
| `usage.trouble` with `the clock of this server` | its clock is more than three days ahead of the others: [When a clock is wrong](#when-a-clock-is-wrong) |
| `usage.trouble` with `tenant …` or `invoice …` | the caretaker could not count, close or send, and tries again in its next round |
| `voice.not_counted` | a sound could not be written to the ledger. It was free |
| `call.time.not_recorded` | the time of a call could not be written. The next entry of the call has it; after its last one it is free |
| Fewer call minutes than on the bill of your provider | that is so by design: it bills the notice, our working time and whole minutes of each call. Put the difference into the price ([0127](../decisions/0127-what-is-counted-and-what-it-may-cost.md#the-time-of-a-call)) |
| 409 when a plan is given | the plan was changed since you asked, or the month is closed: ask again |
| "Everything is counted" says no | there is more in the ledger than one look reads, for instance after an update. The caretaker goes on |

## Known limits

- The length of what is spoken is computed from its letters: an estimate, the same for everybody.
- Sound is counted on the web, and in a call its time. A voice note on WhatsApp is not heard at all as yet.
- Silence in a call is counted until it ends the call. When the provider's message that a call is over comes late, at most five minutes are added; when it never comes, the last stretch is free.
- A sign-in begins another conversation, in a call too.
- A clock that is wrong by less than three days closes a month by as much too early, and one that gains less than three days from round to round takes the kept time along. One person confirms a day, together with the clock of the server that answers.
- Whoever asks for a person in words that no rule of the pack knows is not understood at a limit: no model is asked. They are told which words to use.
- What cannot be written to the ledger is free. A limit whose count cannot be read lets customers go on.
- Records from before this version name no channel and no conversation.
- No plan can change in the middle of a month, and there are no years, discounts or credits: that is for the system that sends invoices.
- When a server stops after a sound was counted and before the text came back, a customer who speaks again has two sounds counted. The same recording sent again is one.
- Somebody at the operator who writes a wrong amount into a plan and finds a second person to agree has put it into force: the platform checks the form of a plan, not its sense.
