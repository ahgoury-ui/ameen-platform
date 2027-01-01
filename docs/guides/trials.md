# Self-serve trials

Somebody writes an address on a public page, opens the link that is mailed to them, and has a place of their own in which the assistant answers from made-up data. It ends by itself and everything in it is erased. Nobody of the operator's does anything in between. Decision [0128](../decisions/0128-a-trial-that-nobody-of-ours-makes.md). It is off until the operator writes it into the settings and two people open it.

## Try it on your own computer

```
npm run start:sign-up      # then open http://localhost:8090
```

The first page leads to the page to sign up on and to the letters: none is sent, they are shown there. Nothing needs an account. `npm run test:browser` goes the whole way in a real browser, in English and Arabic, with the keyboard. The demo is refused in production.

## Set it up

1. **Hosts.** One for the page, such as `try.example`, and a domain for the trials and nothing else, such as `trials.example`: each trial is at `<its id>.trials.example`, so name service and certificate need `*.trials.example`. Both are reserved: no tenant can take one.
2. **Letters.** An address over HTTPS that takes `{ "from", "to", "subject", "text" }` as JSON with `Authorization: Bearer <key>` and an `Idempotency-Key`, and answers with a status from 200 to 299. Several mail services take something like it; for any other put a few lines in front. SMTP is not spoken. A `directory` in place of `url` writes each letter into a file and is refused in production.
3. **The settings of the operator** ([Server](server.md)):

```json
{
  "signUp": {
    "host": "try.example",
    "trials": "trials.example",
    "packs": ["generic", "bank", "hospitality"],
    "mail": { "url": "https://mail.example/send", "credentialRef": "env:MAIL_KEY", "from": "trials@example.com" }
  }
}
```

4. **A plan for trials** ([Usage and plans](usage-and-plans.md)) that takes nothing new when its turns or conversations are used up. One that only charges is not accepted.
5. **Open it** in the operator's console under *Trials*: one person asks, another approves.

| Setting | Without it | From, to | What it bounds |
| --- | --- | --- | --- |
| `days` | 14 | 1, 90 | how long a trial lasts |
| `warnDays` | 2 | 0, 30, and less than `days` | how long before its end a letter says so; with 0 there is none |
| `atOnce` | 50 | 1, 500 | trials at one time. This holds exactly |
| `perDay` | 20 | 1, 500 | trials made on a day (UTC) |
| `mailsPerDay` | 200 | 1, 10,000 | links asked for on a day by everybody together, whether a letter went out or not |
| `perNetwork` | 5 | 1, 1,000 | links asked for on a day from one address on the network; an IPv6 one by its first 64 bits |
| `perAddress` | 3 | 1, 20 | links for one mailbox on a day |
| `port` | none | a port, or `"own"` for the one the server has | the port in links, on one's own computer only |
| `models` | none | `{ "routes": ["…"], "dailyTokens": 20000 }` | which routes a trial may use, and how many tokens one trial on a day |

**Cost.** A trial asks no model unless `models` names one, and is then answered by the rules and made-up data of its pack. With `models`, the most a day can cost is `atOnce` times `dailyTokens`. A route that does not exist gives no model and no fault: look at one trial after you set it.

A server behind a proxy has to know the address of its visitors ([Server](server.md)), or all of them count as one network.

## What the person has

- The page of the trial, with the chat and a first question written in it. They press the button to send it. `firstQuestions` in the manifest of a pack names it ([Packs](packs.md)); a pack without one cannot be offered.
- The console, as one person who reads everything and changes nothing but the switch of their own trial.
- A sign-in of 12 hours. To come back later, or on another device, they ask for a link again: it leads back to the same trial.
- A button that ends the trial. Everything goes within half an hour.

They cannot connect a system, take a host or an issuer, turn on WhatsApp, calls or the voice, invite anybody, send security events, or bring in or take out a file. One rule on the server refuses all of it, and the guard for outgoing requests has no way out for a trial.

## Run it

- **Who has one**: *Trials* in the operator's console, or `GET /admin/api/platform/trials`. No address is shown.
- **Somebody asks what you keep of them**: *Find a trial by its address* (`POST …/trials/find`). To erase it, end that trial. That you looked is on record, without the address. Do not write their address into a reason: reasons stay in the ledger.
- **End one at once**: one person. It is out of service at once and erased after a quarter of an hour.
- **Close sign-up at once**: one person. Trials go on until they end; no more links are sent, also not to those who have one. Opening it again needs two.
- **Taking `signUp` out of the settings** closes everything: page and trials are not served, no letter goes out, and the trials still end and are erased.
- **Records**: `platform.trial.opened`, `platform.trial.ended`, `platform.trial.looked_for`, `platform.sign_up.closed`, and the change `platform.sign_up.open`, in the platform's ledger.

## When something does not work

| What is seen | Why, and what to do |
| --- | --- |
| No letter arrives | `trials.trouble` in the log says whether sending failed. Nothing there: the address had its links for today, or the letter is with their spam |
| "Trials cannot be made at the moment" | nobody opened it, somebody closed it, or the settings have no `signUp` |
| "Every place is taken" | `atOnce` or `perDay` is reached. End some, or set more |
| The link says it can no longer be used | it is older than 30 minutes, was used in another browser, or its trial has ended |
| Trials do not end | no server with the role of a worker runs, or the time that months are closed by stands still ([Usage and plans](usage-and-plans.md)) |
| A trial is not served any more and still on the list as open | its days are over. A second look an hour later has to find the same before it is erased |
| One trial stays "being erased" | another quarter of an hour has to pass, or the log names what stops the erasure. It is tried again in each round |

## Known limits

- Ending by time takes an hour longer than the days, because two looks have to agree; the trial is out of reach meanwhile. Where only one server runs and its clock stays ahead by less than three days, trials end that much too early, and that cannot be undone: keep its clock right.
- The adapter for letters over HTTPS was tried against a stand-in and never against a service. Letters that come back are not noticed.
- Whoever reads somebody's mail can open their trial. That is all a proved address means, and no more than made-up data is behind it.
- Somebody who knows an address can use up its links for a day by asking for them. They cannot write a word of their own to it.
- There is no riddle for robots. Somebody with many networks can fill the places for a while; the limits bound what that costs.
- After a restore from a backup, trials that had ended since are there again, with their addresses. Those whose days are over end in the next round; the others until you end them or their days are over.
- The platform cannot tell whether your mail service keeps the addresses it is given. That is between you and it.
