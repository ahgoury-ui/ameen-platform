# WhatsApp

Customers write to a tenant by WhatsApp and are answered by the same assistant as on the web: the same rules, the same questions before a change, the same people behind it. Decision [0124](../decisions/0124-whatsapp.md) says why it is as it is. It is off until a tenant turns it on, and it was tried with a stand-in for the provider only, never with a real account.

## Try it without an account

```
npm run start:whatsapp      # then open http://localhost:8090
```

This is the demo with a telephone at each tenant ("a telephone with WhatsApp"). Nothing leaves the machine.

- With `demo-shop` it is on already. Write "What are your opening hours?", then "where is my order DS-20417". The answer has a link: open it, be `cust-1`, and type the 8 digits on the telephone. Then "cancel order DS-20417", and press **Confirm**.
- "Bring the last message a second time" is what the provider does now and then. Nothing is done twice.
- "The next answer of the platform" can be refused or lost, to see what is said then.
- With the other tenants it is off, as in every new one. Turn it on in the console as below; the page shows the values under "What the console asks for".
- For a person who answers: name a queue in the console of `demo-shop` ([Answering customers](control-plane.md#answering-customers)), write "I want to talk to a person", and take the request.

The demo understands requests about orders in English only, because it has no language model. Its answers, buttons and pages are there in both languages.

## What you need later

| What | Where it comes from | Where it goes |
|---|---|---|
| An account of your business at the provider (Meta), with its checks passed | Meta's business portal. In your business's name, not in a person's | nowhere here |
| An app in that account with the product WhatsApp | Meta's portal for developers | nowhere here |
| A telephone number that no WhatsApp app uses | your telephone company, or a test number of the provider | the provider. Here goes only its **id**, a long number that the portal shows beside it: field "Id of the number" |
| The **app secret** | the app's basic settings | the tenant's place for secrets; its reference into the console |
| An **access token** that does not run out within days: one of a "system user" with the permission to send messages | the business portal | the same |
| A **word for the address**: 32 random letters and digits | you make it up | the tenant's place for secrets, and into the provider's form |
| An https address the provider can reach | your host name for this tenant | the provider: `https://<your host>/v1/whatsapp/webhook` |

What the provider asks for its services, and which terms hold, is between you and the provider. Look at both before you turn it on, and ask whoever is responsible for privacy: **messages pass through the provider's cloud and can be read there.**

A secret is never typed into the console or into a chat. The operator puts it where the secrets of this tenant lie (`tenantSecretPrefixes`, [server](server.md#the-operators-settings)), and the console gets a reference such as `env:demo-shop_ACCESS_TOKEN`.

## Turn it on

1. The operator puts the three secrets in their places. The deployment must reach `graph.facebook.com` by https; nothing else has to be allowed.
2. In the console, **WhatsApp**, somebody with the role `tenant_admin` asks for the channel: the id and the three references.
3. Somebody with the role `privacy` (or a second `tenant_admin`) reads under **Approvals** what passes through the provider, and approves it. The first one carries it out.
4. Only now give the provider the address and the word, and subscribe to `messages`. The provider asks at once whether the address is yours; before step 3 it gets no answer.
5. So that customers can sign in: the issuer of your customers needs `signIn` ([identity](identity.md#token-issuers)), and your sign-in has to allow `https://<your host>/v1/whatsapp/callback` as the address it returns to. Without it customers get general answers and no link.
6. Write to the number yourself.

**Turn it off**: "Turn it off now" on the same page, by one person, at once. Roles `tenant_admin`, `privacy`, `security`. What was not answered yet stays unanswered. Then take the address away at the provider too.

**Another secret**: put the new one in its place. The access token is read again when the provider refuses the old one; the app secret within the time secrets are remembered. For another place, ask for the channel again with the new reference.

## What customers see

- The first answer says that they write with an automated assistant. Where a consent is needed, they are asked for it before anything else, once: with buttons, or they write the very words "I agree". What they write before that waits and is answered afterwards.
- Only text is read. Pictures, sound, places and files are answered in words and never fetched.
- What is theirs, they get after signing in: a link, their usual sign-in, and 8 digits to type. It holds for one hour, or until they write "sign out". Knowing the number is not enough for anything.
- Before a change they are asked, with the values, and press a button or write "yes". A clear yes in writing is enough for every action that asks for one, as on the web. An old button does nothing and says so.
- Documents that are only for some customers are used in answers to them after signing in, as on the web, and not once that has ended.
- An answer that could not be sent before the sign-in ended is not shown to whoever holds the telephone then. They are told that a message waits, and get it after signing in.
- When an answer may have been lost, the next one says that an earlier one may not have arrived.

## What staff see

A request for a person comes to **Requests for a person** like any other. What staff write goes to the telephone within about a second. At the message it says when it could not be sent, most often because **the customer has not written for 24 hours**: the provider takes no ordinary answer after that. The customer gets it when they write again; if it cannot wait, call them.

**A customer asks for their data or its erasure and gives their number**: **WhatsApp**, "Whose number is it?" (role `privacy`). The answer is a name such as `line:whatsapp:…`; use it as the customer of a data request. If they also signed in, make a second request for their customer number. What the provider holds, and what is on the telephone, is not reached by it.

## Limits

Looked up on 2026-12-31 in the provider's public documentation, version v26.0; the pages are named in the decision. They stand in one file, `packages/channels/src/whatsapp/limits.ts`. Look there again before you go live and once or twice a year.

| | |
|---|---|
| one text | 4,096 characters; 1,024 with buttons. Longer answers come in several messages; nothing is left out |
| buttons, lists | 3 buttons of 20 characters; else a list of 10 under the title "Options". More choices make more lists |
| after the last message of the customer | 24 hours, less one minute |
| one customer | 60 messages a minute |
| requests to a tenant without the channel, from one address | as for a host name nobody has: 60 a minute, then 429 |
| notices with a wrong signature from one address | 20 a minute at one tenant and node; then 429 |

Not there in this version: messages to somebody who has been silent for a day (templates), more than one number for a tenant, pictures and voice, and actions that need the customer's own token at your system.

## When nothing arrives

| What you see | Look at |
|---|---|
| The provider says that the address cannot be checked | Is the channel on? Is the word the same in both places? In **Audit**: `whatsapp.request.refused` with `webhook_word` |
| Customers get no answer, and **Audit** has `whatsapp.request.refused` with `signature` | The app secret is not the one of this app |
| The same with `number_of_another` | The id of the number is not the one the messages come to |
| **Audit** has `whatsapp.message.not_sent` with `refused` | The access token has run out or may not send, or the provider has blocked the number. The code beside it is the provider's |
| `whatsapp.message.not_answered` with `too_late` | The platform or the provider was away for a day |
| Nothing in **Audit** at all | The provider does not reach the address: the host name, the certificate, the subscription to `messages` |

Records name a customer by the line and never by the number.
