# Telephone

Customers call a number of a tenant and talk to the same assistant as in the chat: the same rules, the same questions before a change, the same people behind it. Decision [0126](../decisions/0126-telephone.md) says why it is as it is. It is off until a tenant turns it on, and it was tried with a stand-in for the provider only, **never on a real line**.

Only calls that come in. The assistant calls nobody, and puts nobody through.

## Try it without an account

```
npm run start:call      # then open http://localhost:8090
```

This is the demo with "a telephone call" at each tenant. Nothing leaves the machine. The page says what is made up: the line, the hearing (you type what you say, and choose how surely it is heard) and the voice. Everything that is answered comes from the platform.

- With `demo-shop` it is on already. **Call**, press 1, and say "what are your opening hours", then "where is my order DS-20417".
- Press 9 to hear how to sign in. Open the page of `demo-shop`, sign in there, open the chat, choose **I am on the telephone**, and key the 8 digits into the call.
- "cancel order DS-20417", then the key 1, or "yes, confirm". Try a "yes" that is heard badly: nothing is done, and it is asked again.
- "Say nothing", "Say something that gets lost" and "Bring the last request a second time" are what happens on real lines. Nothing is done twice.
- For a person: name a queue in the console of `demo-shop` ([Answering customers](control-plane.md#answering-customers)), press 0, and answer as `demo-desk`. What you write is read out in the call.
- The chat of `demo-shop` has the button **Talk** too. Its microphone is real and its provider is not: it answers with a tone and understands nothing ([Voice](voice.md)).
- With the other tenants both are off, as in every new one.

## What you need later

| What | Where it comes from | Where it goes |
|---|---|---|
| An account at a provider of telephone lines in the form the platform knows (Vonage's Voice API), with a number of your country | the provider. In your business's name, not in a person's | nowhere here |
| An application there with the capability "voice", linked to the number | the provider's portal | nowhere here |
| The **signature secret**, 16 bytes or longer, with signed webhooks turned on | the provider's settings | the tenant's place for secrets; its reference into the console |
| Two https addresses the provider can reach | your host name for this tenant | the provider: `https://<your host>/v1/calls/answer` for the answer, `https://<your host>/v1/calls/event` for events. **Both with the method POST**; the provider's own choice for the first is GET, which is refused |

No key with which the platform could make or end calls is needed, so none is asked for.

What is paid at the provider: the number, each minute, hearing and speaking. Look at its price list for your country.

**What the law asks in many countries**, for you to clear with whoever knows it: telling people at the beginning that a machine answers, their agreement before what they say is processed or recorded, an agreement with the provider, and rules for the number itself. The platform says and asks the first two in each call. It is designed to support compliance with such rules; whether you comply depends on your notice, your agreements and your use.

## Turn it on

1. The operator puts the secret in its place ([server](server.md#the-operators-settings), `tenantSecretPrefixes`). The server has to know its own address behind a proxy: the script of a call names it.
2. In the console, **Telephone**, somebody with the role `tenant_admin` asks for it: the number with the code of its country in digits, the reference, the minutes of a day.
3. Somebody with the role `privacy` (or a second `tenant_admin`) reads under **Approvals** what passes through the provider, and approves it. The first one carries it out.
4. Only now give the provider the two addresses.
5. Call the number yourself, in both languages, from a noisy place too.

Hearing and speaking are the work of models. So nobody can call where the autonomy of the tenant allows no model, in safe mode, and while the tenant is stopped.

**Turn it off**: "Turn it off now" on the same page, by one person, at once. Roles `tenant_admin`, `privacy`, `security`. A call that goes on ends at its next step. Then take the number from the application at the provider too.

**Another secret**: put the new one in its place, and change it at the provider in the same minute. In between, calls are refused.

## What callers have

- First who answers, in the words of the tenant's pack, what happens to what they say, and **"if you agree, press 1"**; with two languages, 2 for the other one. Nothing is listened to before.
- 0 asks for a person, `*` says the last thing again, 9 tells how to sign in. While something is asked, 1 is yes and 2 is no.
- What is theirs, they get after pressing 9 and then the 8 digits of the site: good for five minutes and one call. Eight digits without the 9 before are not taken, so an order number is no try to sign in. **The number they call from is worth nothing**, because it can be forged. The sign-in ends with the call, or with that of the site.
- They may read what they may read on the site: documents for members are answered from for a member.
- What needs a fresh proof on the site, or the customer's own token at your system, is not done in a call.
- Before a change the whole question is said, with its values, and cannot be interrupted. A hum, a yes that was heard badly, and silence are no yes.
- Whoever asked for a person before they signed in hears that this request is closed, and asks again. Nobody at the desk answers into nothing.
- Whoever asks for a person is told that nobody can put them through or call back. They can stay on the line, and what staff write is read out to them. Whoever has signed in finds it on the site afterwards too.
- When something takes long, they hear that it is worked on. After a minute they are told that it is not known how it ended, and where to look: never that nothing was done.

## Limits

| | |
|---|---|
| one call | 30 minutes |
| calls that begin | 30 a minute at one tenant |
| a tenant | the minutes it set, for all calls of a day (UTC) together. A plan may include call minutes for a month and stop there ([Usage and plans](usage-and-plans.md)): then a caller hears that only a person can be asked for (key 0, or saying what is urgent), and every other new request ends the call with a sentence once nothing is open in it |
| an answer at once | about 600 letters, some forty seconds; "go on" for more |
| silence | three times in a row, then goodbye. Longer for somebody who fetches the digits, and for somebody who waits for a person |
| the next digit, while they copy them | 10 seconds; a part of the digits is asked for again and not counted. This ends with the next answer to something else, and after 20 steps, about four minutes of silence. To sign in after that they press 9 again |
| wrong digits | 5 in a call; 30 in an hour at one tenant, then nobody signs in by digits for the rest of it |
| requests from one address that are refused before a good signature (none, a wrong one, too large, not a POST) | 20 a minute at one tenant and node; then 429 |

The limits of the provider were looked up on 2026-12-31 in its public documentation. They stand in one file, `packages/channels/src/call/line.ts`. Look there again before you go live and once or twice a year.

**What the signature does not cover**: the number of the step stands in the address, and only the body is signed. Somebody who could read a request on its way could bring it again within five minutes, for another step of the same call. TLS is what keeps it from being read: give the provider https addresses only.

## When something does not work

| What you see | Look at |
|---|---|
| The provider says it gets 404 | Is the channel on, is the host name the tenant's? What is off answers like a host nobody has |
| It gets 405, and **Audit** has `call.request.refused` with `method_not_allowed` | The method of the address is GET. Set it to POST |
| Callers hear nothing, and **Audit** has `call.request.refused` with `signature` or `no_signature` | The secret is not the one of this account, or signed webhooks are off |
| The same with `time` | The clock of the server is wrong by more than five minutes |
| The same with `number_of_another` | The number in the setting is not the one that was called |
| "This call cannot go on" | The provider did not reach the server for a step: the address behind the proxy, the certificate, a stop |
| "We cannot take this call now" | **Audit** has `server.limit.reached` with `call_minutes` or `calls` |
| "The assistant cannot take new requests at the moment" | **Audit** has `metering.limit.reached`: the plan of the tenant is used up. Key 0 still reaches a person ([Usage and plans](usage-and-plans.md)) |
| `call.time.not_recorded` in the log | The time of a call could not be written to the ledger ([Usage and plans](usage-and-plans.md#when-something-does-not-work)) |
| Everybody hears that they need to sign in | The tenant answers nobody it does not know. That is its setting for the chat too |

Records name a call by a digest. The number of the caller is written down nowhere.
