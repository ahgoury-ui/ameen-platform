# 0124 — WhatsApp: a second channel, and what a telephone number is worth

Date: 2026-12-31. Work package: WP18, part A. Written before the code; what the build changed is changed here. How to set it up and try it: the guide [WhatsApp](../guides/whatsapp.md).

**In one sentence.** A signed notice of the provider is kept as one message, a job of the store makes one governed turn of it, and the words of that turn go back in the form that WhatsApp can show; the channel decides nothing.

It is off until a tenant sets it up, and nothing in it needs an account until then: the tests and the simulator use no network.

## What comes in

`GET` and `POST /v1/whatsapp/webhook`, at the tenant's own host.

1. **The host says which tenant**, as for every other request. A host of no tenant, and a tenant without the channel, get the same 404: this is found before anything of a body is read, and counts against the address (60 a minute, then 429).
2. **The size first** (3 MB, the most the provider sends), then the signature: HMAC-SHA-256 over the raw bytes with that tenant's app secret, compared in constant time by the kernel's registry. Only then is anything parsed. A wrong or missing signature is 401 and recorded; after 20 in a minute from one address at one tenant the rest get 429 and no record, so that nobody fills the ledger. The usual limit per address does not hold for signed notices: all customers of a tenant come from the few addresses of the provider.
3. **The number it came to must be the tenant's.** A signed notice may hold several changes. One for another number is refused and recorded by itself, the rest is taken.
4. **Each message is kept, once**, under a digest of the provider's id for it, and a job is queued. Then the answer is 200. When the store does not take it, the answer is 503 and the provider sends it again. Nothing is held in memory only.
5. **One line may write 60 messages a minute.** What is over is refused and recorded; the others are answered.

- *One address for all tenants, and the tenant found by the number*, was refused: one secret would then speak for every tenant, and the tenant would come from the body of a request. The provider lets an address be set for each account and number, so nothing is lost.
- The challenge of the provider is answered only when its word is the tenant's (constant time) and the challenge is up to 100 letters, digits, `_` or `-`, as plain text.

## One message, one turn

The job of a message takes a lease on the conversation, so two servers never answer one person at once, and takes the oldest message that waits. The key of the turn is made from the provider's id, so the engine itself gives the same answer to a second try. A message that waited longer than 24 hours is not answered, because nothing may be sent any more; that is recorded.

The record of a message outlives its content: content goes when it is answered, the digest stays for 8 days. The provider repeats for up to 7. While the turn of a message is stuck, for instance because its server was killed, the message is looked at again for ten minutes; after that the customer is told in the words of the engine that it failed. It is not carried out again.

**Whoever begins again comes to the same.** A process can stop between any two writes, and the store can fail at any. So a message is marked as begun before anything is done for it, and until it is answered no other message of the line comes before it. Until its answer is written down, the conversation stays as the message found it: the buttons it pressed, the consent it was asked for, the digits it is wrong about. The answer is written together with what it makes of the conversation; that is done next, and then the answer is sent. Doing any of these twice changes nothing. *Changing the conversation first* was built and was wrong: an order was cancelled, the process stopped, and the second try found no button any more and said that nothing had been done.

- A message that was begun while somebody was signed in, and is taken up when that is over, is not begun again as somebody else's. The line is told that what became of it cannot be said there, with the way to sign in.
- Digits of a sign-in are marked as such when they are begun with. They become no message to the assistant, also when they are taken up after their ten minutes.
- What the engine had done when it stopped inside a turn, it says itself: how far it came, or that this is not known.

**Order.** The provider promises none, and its times have whole seconds. So a late message is a turn of its own, in the order we saw it, and what it may agree to is decided by the time it was written: see "A yes".

## Who is writing

**A number gives the level `identified`: we know that it is the same line, not who holds it.** It is lower than `authenticated`, so whatever needs a customer to be signed in is refused by the same rules as on the web, and no customer number of the tenant's systems is ever guessed from it. What a rule of the tenant permits to somebody `identified` is permitted here as everywhere.

- The customer is a *line*, `line:whatsapp:<digest>`: keyed by the tenant's key, from the provider's own id for the person where it gives one (it changes when the person takes another number), and from the number where it does not. No issuer of a tenant can hand out a name that begins with `line:`, and the action gateway refuses to give one to a system of the tenant as its customer.
- *Looking the number up in the tenant's customer list* was refused: numbers are given to other people after some months, SIM cards are taken over, and families share one.
- When the provider says that somebody changed their number, the old id loses its sign-in and its conversation.

**How a customer reaches a higher level.** Where an answer needs a sign-in, the message ends with a link of the tenant's own host.

| Step | Why |
| --- | --- |
| The link holds a random code, once, 10 minutes. No session, no number, no name. | An address is copied, logged and looked at by programs that make previews |
| Opening it does nothing. The page says for which conversation it is (the last two digits) and to go on only if the reader asked for it. | Previews open links |
| A button leads to the tenant's identity provider: authorisation code with PKCE, as for staff. | No password passes through here |
| Afterwards the page shows 8 digits. They are typed in the conversation; five tries. | **Otherwise a link is a trap**: somebody sends their own link to a customer, who signs in, and the sender's telephone is then signed in as that customer |
| The conversation is signed in until the token ends, one hour at most, and "sign out" ends it. It starts anew at both ends. | What a telephone shows after an hour is not known to be the same person |
| A new link voids the one before, and not the digits that somebody is about to type. | A message in between would otherwise throw away a sign-in that was just made |

**Documents for some customers** are found by the labels of whoever signed in, as on the web ([0075](0075-labels-of-a-caller.md)): the turn is given the whole caller. The labels are those of the token at the sign-in and end with it; a line that nobody signed in on has none.

The token is not kept. So an action that needs the customer's own token at the tenant's system stays refused on this channel, and `step_up` is reached only if the identity provider said so in that sign-in. The digits are taken before anything becomes a turn, so no model and no case sees them. Eight digits that nobody waits for are a message like any other: they can be the number of an order.

The issuer of the tenant's customers needs a sign-in for this (`signIn`, as for staff). Without one no link is sent, and what needs a sign-in stays refused.

*A code by text message* was refused: it proves the number again, and nothing more. *The link alone*, without the digits, was refused for the reason in the table.

## Disclosure and consent

The first answer of a conversation begins with the tenant's disclosure, also when that answer is only a fixed sentence, and it is said once. Where the tenant demands a consent that is missing, the first thing said is that text with two buttons, and the message is answered after "I agree". It is asked once in a conversation. What is written before the answer waits; that is said in the question, and once more to the first message that comes meanwhile. After the answer everything that waited is answered, in the order it was written. The question comes again only when nobody knows whether it arrived, or when another text has taken its place meanwhile: the button of the old text agrees to nothing.

**What counts as an agreement in writing: the very words of the button, "I agree" or "أوافق", and nothing beside them**; capital letters, spaces and a full stop do not matter. The question says so. It counts only when it was written after the question was read, as a yes does. "Yes", "OK" and "I agree with my wife" can be meant for something else: they wait like any other message. "I do not agree" is a no in the same way.

After a no the customer is told what that means, and what they write then goes to the engine, which refuses whatever needs the consent. The consent is kept by the consent service, with the version that was shown. The engine goes on to ask the same question by itself; the channel only saves the customer a refusal.

## What goes out

The text of the turn, word for word. Buttons and lists carry the choices of the turn and nothing else.

| Limit of the provider | What is done |
| --- | --- |
| text 4096; with buttons 1024 | Split at a paragraph, a line, a sentence, a space, in this order, and not between a number and the word or sign beside it as long as the whole length of a message has one other place. Nothing is cut away. The buttons stand under the last part, which holds the question |
| 3 buttons of 20 characters | More choices, or longer ones, become a list; a label that is too long for its place is numbered and stands whole in the text. A choice without a label is called by its place, "Choice 2" |
| a list of 10 rows (24 characters, and 72 for a description), with a title of 24 for its section | More rows become more lists, which belong to one question. The title is "Options" |
| 24 hours after the customer's last message | Nothing is sent. Staff who write to a customer see it at their message, and it is recorded |
| templates outside those hours | Not sent by this version. They need texts approved by the provider, cost money, and none of the platform's messages is worth waking somebody for. The staff can call |

Where they were looked up, on 2026-12-31, at `developers.facebook.com/documentation/business-messaging/whatsapp/`: `messages/text-messages`, `messages/interactive-reply-buttons-messages`, `messages/interactive-list-messages`, `messages/send-messages` (the window), `webhooks/overview` (3 MB, doubles, order), `webhooks/create-webhook-endpoint` (signature, challenge, 7 days), `throughput`, `business-scoped-user-ids`, `support/error-codes`. Version of the interface: v26.0 of 2026-07-29. The numbers stand in one file, `packages/channels/src/whatsapp/limits.ts`.

**Sent once, or "not known".** The provider has no key by which it would tell a second sending of the same message. So:

- An answer with its own error means that nothing was sent. Those that pass (too many at once, a fault at their side) are tried again, later each time; the others are final.
- No answer, or one that nobody can read, is **not known**. It is not sent again. Every message carries a reference that comes back with its status; if a status comes, it is known after all. If none does, it is recorded as not known, and the next answer begins by saying that an earlier one may not have arrived. *Sending again to be sure* was refused: a question asked twice is a question answered twice, and a figure that comes twice is taken for two.
- A status only moves forward: `sent`, `delivered`, `read`. `failed` is final.

## A yes

- **A button belongs to one question.** Its id is random, points at the last question of this conversation, and is used once. A button of an earlier question, or one that was pressed before, does nothing, and the answer says that nothing was done.
- **A typed yes** goes through the engine's rule: only to the question last shown, and only if written after it was shown. The channel knows when a message was written and what it quotes. A message counts as written *before* the question when the provider's time is earlier than the time the provider took the question, when it is not known whether the question arrived, or when it quotes another message. Then the question is asked again, with its values: the message that held them may be the one that was lost. The times of the provider have whole seconds, so a yes typed in the same second as the question is asked again as well.
- **A clear yes in writing is enough for an action of high risk too, as on the web.** The plan asks for a confirmation that is spoken or tapped, and the engine takes the same yes on every channel. A tenant that wants more for an action asks for a sign-in, a higher level or a member of staff there; the channel adds no rule of its own.
- A reaction (a thumb) is no message and no yes. It is not answered.
- What is asked, with its figures, is the text of the gateway's question, in the same message as the buttons.

## A person takes over

The channel is the first to have `OutboundPort` ([0123](0123-a-person-takes-over.md)). What a member of staff writes is sent when it is written, by the job of the case, marked as from a person like on the web, under the rules of the case: a message that was written for somebody signed in is not sent to a line whose sign-in has ended. The customer gets one notice that a message waits, with the link. The id of a message is what tells doubles. A closed window is a final refusal, shown to staff at the message in English and Arabic; the message is given to the customer when they write again.

**The assistant's own answers are held to the same.** One that was made while somebody was signed in, and waited for the provider, is looked at again right before each of its messages is sent. When the sign-in is over it is not sent: the line is told that something waits, with the link, and the answer is given to that customer after they sign in there again, and to nobody else, as text without its buttons. It waits 26 hours at most.

## What is kept, and for how long

| | Kept | For |
| --- | --- | --- |
| the number, or the provider's id, to answer to | sealed, one record for each person | 48 hours after the last message; it cannot be used after 24 |
| what was written | sealed, until it is answered | 26 hours at most |
| digests of messages, and what became of each sending | digests, no text, under the line | 8 days |
| the conversation: session, last question with its values, sign-in | sealed, in the record of the person | as that record; the question until it runs out, the sign-in one hour |
| on which lines a customer signed in | digests | 50 hours |
| an answer that waits for a sign-in | sealed, with a digest of the customer | 26 hours at most |
| a link that was not used | digest | 10 minutes |
| from a digest of the number to the id | keyed digest | 400 days, so that staff can find a person who asks for erasure and gives a number |

**Nothing names a customer for longer than the way from the customer to it.** A sign-in, digits nobody typed and a link are over at their time. Whoever reads the record of a line finds nothing of them after that, and whoever writes it writes it without them: so a line that goes on writing loses them with the first message after the hour, with what was shown in that conversation. A line that never writes again keeps the sealed record as it was, and loses it 48 hours after its last message; the way from the customer to the line lasts longer than that.

Erasure, the copy for the person, retention and the archive of a tenant reach all of it; the number never stands in a log, a trace, a metric or the ledger. The ids of the provider hold the number in a form anybody can read, so they are kept as digests only. A request about a customer who signed in on a line reaches what is kept here too, without telling them the number: it may be somebody else's telephone.

**An erasure while something is written** leaves nothing. Whatever writes takes the stamp of the erasures first and looks at it again afterwards; when somebody was erased in between, all of the line goes once more, and nothing is said to them. The record of the person goes first, so whoever reads in the middle of an erasure finds nobody.

## Setting it up

One setting for a tenant (`server.whatsapp`): the id of the number and three references to secrets (app secret, word of the webhook, access token). It is a change (`channel.whatsapp.set`) that a second person approves: `tenant.manage` asks, `privacy.manage` approves, because conversations then pass through another company; the change says so in plain words in English and Arabic, and the words are part of what is approved. Turning it off takes one person (`tenant.manage`, `privacy.manage` or `security.manage`) and works at once: a way out must never wait. That it was turned on or off, a notice nobody signed, and a sign-in that failed are security events ([0112](0112-security-events-to-a-siem.md)).

The address of the provider is the operator's setting (`whatsappApi`), not the tenant's. It is called through the guarded fetcher, as every other address.

## Refused, in one line each

- *The provider's library*: a runtime dependency for one POST.
- *Fetching pictures, sound and places*: files from strangers, personal data nobody asked for, and nothing here would read them. The customer is told so in words.
- *Answering inside the webhook*: a turn takes longer than the provider waits, and a stopped process would lose it.
- *Reading the number out to staff*: a case names the channel; the number is in the sealed record only.
- *The provider's end-to-end promise as our own*: messages are readable at the provider's cloud. The change that turns the channel on says so.

## What it cannot do

One number for a tenant. No templates, so no message to somebody who has been silent for a day. No action that needs the customer's own token. The provider's marks for bold and italics (`*`, `_`) are not taken out of an answer: a text with them may look different, its characters are the same. The clocks of the servers have to be right to a few seconds, as for tokens.

A request for a person that was opened before a sign-in stays with the line; after it the customer sees the requests of their own. A `failed` that comes after a message of staff was taken stands in the ledger and not at the message. When a server is killed in the middle of a sign-in or of "sign out", the ledger can have two records of it.
