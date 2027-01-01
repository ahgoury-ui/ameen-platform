# 0128 — A trial that nobody of ours makes

Date: 2027-01-01. Work package: WP19, part B. Written before the code; what the build changed is changed here. How to use it: the guide [Self-serve trials](../guides/trials.md).

**In one sentence.** Somebody writes an address on a public page, opens the link that is mailed to them, and is the one person of a tenant that was just made, holds only made-up data, can reach nothing outside, and is erased by itself; off until two people of the operator turn it on.

## What a trial is

A tenant like any other, in the same store, behind the same checks, with one thing more in its record: `trial`, and in it the time it ends. Nobody can put that into a record or take it out: a trial never becomes a customer's tenant. Whoever stays gets a tenant of their own, made by the operator.

- Its id is `trial-` and 16 random letters, its name "Trial" and the first of them. No word of the visitor's is in a name, a host or a mail, so none can pass for an organisation. Ids of this form are refused to everybody else.
- Its host is that id below a domain that the operator keeps for trials. It is worked out and not bound: there is nothing to write, to forget or to take over, the whole domain is reserved, and a tenant that is no trial is not served there.
- It has one pack of the visitor's choice, the rules the pack brings, the demonstration data of the pack, and the plan the operator chose for trials ([0127](0127-what-is-counted-and-what-it-may-cost.md)). It gets no invoice.
- *The sandbox of [0070](0070-the-sandbox.md)* was refused as the trial: it forgets everything after each request, and what somebody wants to see is the console after the conversation.

## The way in

1. **The page** has its own host, `signUp.host`. *The host of the operator's console* was the other idea; an operator may want that one closed to the world, and two sign-ins on one host share their cookies. Without a script; English and Arabic.
2. **Before any work the limits are asked**, from the cheapest: of this process for the address on the network, then in the store for the network (an IPv6 one by its first 64 bits), for the address, for all mails of the day, and whether there is a place. All are counted before the mail is made, and the one for the day counts everybody who asks, whether a letter goes out or not: otherwise the answer would tell which it was.
3. **The mail** is ours to the letter. The visitor chooses its language and nothing else. It has a link for 30 minutes.
4. **The link** opens the second page, which does nothing until its button is pressed, because programs that look into mails open links too. It works once. The browser that asked is known by a cookie and goes on with the button; any other is shown the address in part and asked whether it is theirs, so that nobody is led into somebody else's trial without a word. Pressed twice, or again after a server stopped, it goes on for the browser that used it first, for as long as the link would have held.
5. **The trial is made**, and the browser is sent to its host with a word that holds for a minute and once. There it gets its sign-in.

**What is not told.** Whether an address is known: the page says the same for a new address, for one that has a trial, and for one that had too many mails today, and the mail is sent after the answer. When every place is taken, a new address and one with a trial are told so alike, and only the second gets a letter. Whoever has a trial and asks again gets a link that leads back into it. Only what is true for everybody is said in words: closed, full, too many requests from this network.

## The sign-in, the most dangerous part

A trial has no identity provider, and the platform did not sign anybody in before. *An issuer inside the platform that makes tokens* was refused: whoever could make one for a trial could, by one mistake, make one for a bank. So there are no tokens. A sign-in is 32 random bytes, kept as a digest **in the data of the one trial it is for**; it is looked up there and nowhere else.

| Word | Holds | For |
| --- | --- | --- |
| the one in the address after the link | 1 minute, once | getting the next |
| the one in the cookie of the trial's host (`__Host-`, no script, strict) | 12 hours | the console, as `trial-owner`, with the roles `auditor` and `operations`; and getting the next |
| the one the chat page holds | 1 hour, and not longer than the cookie's | the chat, as the made-up customer `trial-customer` |

- Its level is `authenticated` and never `step_up`: an address was proved, and nobody's identity.
- One file makes and checks them (`packages/server/src/trials/sign-in.ts`). The way in asks it only for a tenant whose record says `trial`, and asks nobody else for such a tenant: no token, no API key, and no sign-in of the operator's staff opens a trial either. At any other tenant and at the operator's console the words are nothing.
- A customer who has not signed in is not served. Only the one person can use up what the trial may use.
- It ends with its hours, with signing out, with the trial, and with the erasure, because it lies in what is erased.

## What a trial cannot do

One rule (`packages/control-plane/src/trials/may.ts`): in a trial every route that changes something, or that gives out a file, is refused, except those that carry a mark of their own. Three do: searching conversations, checking the ledger, and the trial's own kill switch. So a route that somebody adds is closed to trials until they think of them. The roles do not hold most of it either; the rule does not rely on that, and the test goes through the whole table with all roles.

Beside it, for what does not come by a route: the guard for outgoing requests refuses every address for the id of a trial, and the operator cannot give one a host, a token issuer, another record or another plan. A model is asked only where the operator names its routes and a number of tokens for a day; otherwise a trial is answered by rules: its limits then name a route that does not exist and no tokens, each of which alone keeps every model away. Where the deployment has the offline model that is used. Trials are left out when a new model is judged by its traffic.

## Making one

`pointer → place → record → tenant → plan → rules → models → in service → done`, each written over what was there and looked up first, so that whoever comes later goes on from the same point: the same person who presses again, or another server. The pointer leads from a keyed digest of the address to the id, and only one can be written: two clicks on two servers make one trial. What nobody went on with for ten minutes is cleaned up by the caretaker, and so is a trial without a record. What is suspended or erased in this way is only a tenant whose own record says `trial`; the form of an id is not enough. A tenant is out of service until the last step but one.

Places are names in one record, so "at most 50" holds exactly, also for servers that count at the same time. What was left over is freed only as it was read: whoever goes on with a trial takes its place and its address anew. A place without a record is freed after ten minutes, so the place is asked for once more when the record is written: a server that stood still in between would otherwise have a trial too many.

## Its end

After the days of the operator (14 unless set, 90 at most) the trial is no longer served, by the clock of the server that is asked. Erasing cannot be taken back, so it goes by the time that months are closed by, which one wrong clock does not move by more than three days, and by two looks: a first finds the days over and writes that down, a second finds the same at least an hour later, and any server that finds them not over in between takes it back. So one wrong clock among several ends nothing. *With a single server whose clock stays wrong by less than three days nobody is there to disagree*: a trial then ends that much too early. Some days before, a mail says so. It goes out of service, rests for 15 minutes as every tenant does before an erasure, and is erased by the same function that erases any tenant. The address left the record when the ending began, and what led from it to the trial before that. Last the record goes and the place is free. The platform's ledger keeps that a trial was made and ended, when, and why: no address and no digest of one.

One person of the operator can end one at once, and so can the person themselves on the page of the trial. One person can close sign-up at once; opening needs two, and names the plan. A plan that stops nothing is not accepted for it. Closing ends no trial that runs; it sends no more links, also not into those.

## The address

It is personal data of somebody who is nobody's customer yet. It is in the link (30 minutes) and in the record of the trial, both in the platform's own data, sealed like everything the store keeps in files or a database ([0117](0117-sealed-at-rest.md)), and in no log, no ledger, no metric and no data of the trial. What counts and finds it is a digest under a key of the store. The operator finds a trial by its address, which is on record, and ending it erases it there. A link that is still out goes with its half hour. [0113](0113-where-personal-data-is.md) lists the places.

- *Remembering addresses after the end*, so that each has one trial for ever, was refused: it would keep what we say is gone. Whoever comes back after the end gets another trial, within the limits.

## The mail

`MailPort` in the kernel: one letter, of our words. Two adapters, and the operator names one:
- **a directory**: the letter is written there as a file, and nothing is sent. It is what one's own computer uses, and it is refused in production. Files older than an hour are removed with the next one.
- **an address over HTTPS** that takes `{ from, to, subject, text }` as JSON with a bearer key, which several mail services do and a few lines in front of any other. It goes through the guard for outgoing requests. It was tried against a stand-in and never against a service.
- *SMTP* was refused: to do it properly (TLS from the first byte or after a command, sign-in, queues, what came back) is a library, and we may have none.

A letter that could not be sent is in the log without its address, and the person asks again.

## The pages in a browser

- The page behind a letter speaks the language of the letter, and the console that of the page that led to it. The browser test found both otherwise: it goes the whole way with the keyboard, in both languages.
- The chat on the page of the trial is the widget as any site has it, with one thing new: `data-question` writes a first question into its field. Sending it is left to the person, so that the first thing said to the assistant is theirs.
- `npm run start:sign-up` does all of it on one's own computer. The links have to name the port the server was given, so `signUp.port` takes `"own"`.

## Known limits

- The word in the address after the link is good for whoever has it in that minute: somebody who sends it on leads another browser into their own trial. There is nothing but made-up data and what they typed.
- Somebody who knows an address can use up its links for the day.
- The record that a trial was opened is written just before it goes into service. A server that stops in between and is not followed by anybody leaves "opened" and then "ended: unfinished".
- Whoever reads the mails of somebody can open their trial. That is all a proved address means.
- Addresses are cheap: a limit for each address holds nobody up who has a domain. What bounds the harm are the limits for the network, the day and the places. Somebody with many networks can fill the places; the page then says that it is full. There is no riddle for robots, because those we know send visitors to a third company.
- `name+anything@` counts as `name@`. Other ways to write one mailbox are not known to us.
- A timing difference between a known and a new address is made small, not shown to be none.
- A trial has no documents to search and no people who take over, and its data is the same for everybody who chose the pack.
