# Server, web channel and widget

`@ameen/server` is one process of the platform: it reads the configuration, gives the modules to each other, serves the public API and the widget, runs the worker, and stops without losing a turn. Decisions 0049 to 0055, and 0063 for the admin API it serves under `/admin` ([control plane guide](control-plane.md)).

## Try it

```
npm ci
npm run start:demo       # http://localhost:8090 has a page per demo tenant, each with the widget
npm run e2e              # the same, as a script without a browser
npm run start:whatsapp   # the demo with a telephone that writes by WhatsApp, without an account (guide "WhatsApp")
npm run start:sign-up    # the demo with a page on which anybody makes a trial for themselves; its letters are shown, not sent (guide "Self-serve trials")
npm run start:call       # the demo with a telephone call, without an account, and the voice in one chat (guide "Telephone")
```

`demo-bank`, `demo-hotel`, `demo-shop` and `demo-clinic` are served at `http://<tenant>.localhost:8080`, offline, from the packs' fixtures. Try "cancel order DS-20417" with `demo-shop` after "Sign in". Browsers resolve `*.localhost` by themselves. The consoles are at `http://<tenant>.localhost:8080/admin` and, for the operator, `http://platform.localhost:8080/admin`; choose who to be on the sign-in page. Refused in production.

`npm ci` runs no install script of any package (`.npmrc`, decision [0085](../decisions/0085-pictures-are-read-by-two-and-confirmed-by-a-person.md)), and nothing here needs one: the PostgreSQL driver is plain JavaScript, and the console is built with a compiler that comes ready-made for each system. A package you add yourself may need its script: look at it, then run `npm rebuild <package> --ignore-scripts=false` for that one.

## Start it

Recipes for the image and for one machine are in the guide [Deploy](deploy.md).

`npm start`, or `node tools/serve.mjs` where everything is built. Configuration is by environment variables ([kernel guide](kernel.md)). For production at least:

| Variable | Value |
|---|---|
| `APP_ENV` | `production` |
| `STORE`, `STORE_URL_REF` | `postgres`, `env:DATABASE_URL`. Run `npm run migrate` with the owner role first ([store guide](store.md)) |
| `SIGNING_KEY_REF` | `file:signing-key.json` with `SECRETS_DIR` set to its directory, or `env:` or a reference into a secret store. Made by `node tools/make-signing-key.mjs > <file>`; the same for every node. Keys with a time of validity, and changing them: [signing](signing.md) |
| `WRAPPING_KEY_REF` | `file:wrapping-key`, or `env:` or a reference into a secret store. Made by `node tools/make-wrapping-key.mjs > <file>`; the same for every node ([keys](keys.md)) |
| `PACKS_TRUSTED_KEYS` | file with the public keys that sign packs |
| `MODEL_PROVIDER`, `MODEL_ROUTES` | a provider, and the file that has it ([model gateway guide](model-gateway.md)) |
| `MODEL_FIRST_START` | `adopt` or `empty`, for the first start on a store ([model gateway guide](model-gateway.md#bringing-in-a-new-model)) |
| `SETTINGS_PATH` | the operator's settings, below |
| `READER_SOCKET` | the socket of the program that reads documents where there is no network ([deploy](deploy.md#the-reader-of-documents)). Production does not start without it, or `READ_WITHOUT_WALLS=accept`: documents of strangers are then read beside the server's secrets and with its network, and each start says so in the log and in the platform's ledger (`reader.without_walls`) |
| `TRUSTED_PROXIES` | addresses or CIDR ranges of the proxies in front, or `none` if clients connect directly. Production does not start without it. With `none` behind a proxy, all clients count as one address |
| `FORWARDED_HOST` | `believe` (the default): the host is what a trusted proxy says in `X-Forwarded-Host`. `ignore`: the host is always that of the request itself, for a proxy that hands it on and does not remove that header |

`ROLE`: `all` does everything; `edge` serves requests; `worker` runs jobs and serves only `/livez` and `/readyz`. At least one node must be `all` or `worker`.

A deployment whose settings are unsafe or incomplete does not start, and says everything that is wrong at once.

A system that none of the built-in connectors can reach gets one of your own, which a program of yours gives to `runServer` as `connectors`: [Write a connector](write-a-connector.md).

### If a start does not end

The log begins with `process.loading` and `server.starting`; then one `server.start.stage` line as each stage begins, with the milliseconds since the start: `settings`, `store`, `signing_key`, `packs`, `models`, `switch`, `listener`. A start that takes longer than `START_TIMEOUT_MS` (two minutes) writes `server.start.timeout` with the stage it was in, and the process ends with 1. A stop signal during the start ends it at once, with 0.

### The operator's settings

A JSON file. Unknown settings are refused. Secrets are references.

```json
{
  "outbound": [{ "origin": "https://erp.internal.example:8443", "tenants": ["demo-shop"] }],
  "tokenServices": { "main": { "tokenEndpoint": "https://sign-in.example/token", "clientId": "ameen", "clientSecretRef": "env:EXCHANGE_SECRET", "audiences": ["orders"] } },
  "secretStores": { "vault": { } },
  "tenantSecretPrefixes": { "vault": "kv/tenants/{tenant}/" },
  "platformIssuers": [],
  "reservedHosts": ["www.example"],
  "consoleHost": "platform.example",
  "apiKeyPeppers": ["env:API_KEY_PEPPER"],
  "requiredConsent": ["service"],
  "whatsappApi": "https://graph.facebook.com/v26.0",
  "knowledge": { "outbound": [{ "origin": "https://intranet.example:8443", "tenants": ["demo-shop"] }], "limits": { "maxSources": 200 }, "nearness": {} }
}
```

`outbound` lists private or plain addresses that connectors and key sets may reach; public `https` addresses need no entry. A scheme in `secretStores` must also be in `SECRET_SCHEMES`.

`knowledge` sets whether web addresses are read as documents at all (`addresses`, off by default unless `READER_SOCKET` is set), which private or plain addresses may be read as documents, how much one tenant may hold, how documents are read (`reading`: `atOnce`, `timeoutMs`, `memoryMb`), whether pictures are read (`pictures`, off by default) and what nearness is worth for an embedding model: guide [Knowledge](knowledge.md). An entry of `outbound` opens nothing for documents: one person adds a document, and two approve a connector. Name an origin under `knowledge.outbound` only when all of it may be told to customers.

`whatsappApi` is where the provider of WhatsApp is reached, with the version of its interface; what stands above is what holds when it is left out ([WhatsApp](whatsapp.md)).

`speech` names the providers that hear and speak for customers who talk, none by default ([Voice](voice.md)).

`invoicesKeptMonths` says for how many months invoices are kept, 12 to 360; without it nothing removes one ([Usage and plans](usage-and-plans.md#invoices)).

`signUp` opens a page on which anybody makes a trial for themselves, once two people have said so; without it there is none ([Self-serve trials](trials.md)).

`consoleHost` is the host name of the operator's own console; without it there is none. It can be bound to no tenant. `platformIssuers` lists the issuers of the operator's staff.

`apiKeyPeppers` names up to four secrets of at least 32 bytes in base64url that are mixed into the hashes of API keys. The first is used for new keys and all of them to check: to change one, put the new one in front and take the old one out when no key made with it is left. Without any, a production start writes a warning.

### Per tenant

`modules.web.set(scope, { origins, timeZone, limits, brand }, by)`: the sites that may embed the widget and call the API, the time zone for dates a customer gives, limits lower than the deployment's, and `brand: { name, color }`, the name and the color of the chat. The widget chooses the color of the text on it so that it can be read. The host name is bound with `modules.identity.hosts.bind`. In a running deployment this is done in the console.

Retention runs as jobs, which the caretaker schedules for every tenant that has set how long data is kept; the worker does them.

## Public API

`GET /openapi.json` describes it. The tenant is the one of the host name. A customer signs in with a bearer token of one of the tenant's issuers; without a token a tenant may allow customers who are not known.

| Request | |
|---|---|
| `POST /v1/disclosure` | opens a session, says that this is an AI system, and names consents that are needed |
| `POST /v1/chat` | one message: `{ sessionId, idempotencyKey, locale?, input: { kind: "text", text } }`, or a button: `{ kind: "ui_action", actionId, value }` with the `value` the button had |
| `POST /v1/chat/stream` | the same, as server-sent events: `status`, `text`, `ui`, then `done` with the whole answer, or `error`. A stream that ends with neither was cut off |
| `POST /v1/chat/confirm` | yes or no: `{ sessionId, idempotencyKey, question, accepted }`, or `token` in place of `question` |
| `POST /v1/chat/messages` | where a request for a person stands, and what was written to the customer since `after`: `{ sessionId, after? }`, with the last message that came, by whichever way, also when it had come before. Only where `/v1/disclosure` answered `people: true`. Wait `askAgainMs` before the next |
| `POST /v1/voice/start`, `/v1/voice/listen`, `/v1/voice/speak` | where `/v1/disclosure` answered `voice`: agreeing to its notice, making text of a sound, and the sound of an answer by its `turnId`. The text goes to `/v1/chat` with `heard`, and in it the proof that `listen` gave ([Voice](voice.md)) |
| `GET`, `POST /v1/consent` | the consents of the customer, and giving or withdrawing one |
| `GET`, `POST /v1/whatsapp/webhook` | for the provider of WhatsApp: its question whether the address is ours, and its signed notices |
| `GET`, `POST /v1/whatsapp/sign-in`, `GET /v1/whatsapp/callback` | the pages on which a customer signs in for a conversation in WhatsApp ([guide](whatsapp.md)) |
| `POST /v1/calls/answer`, `/v1/calls/step`, `/v1/calls/event` | for the provider of the telephone line: its signed requests ([Telephone](telephone.md)) |
| `POST /v1/calls/code` | where `/v1/disclosure` answered `telephone`, for a customer who has signed in: the 8 digits that sign them in to a call of theirs |
| `GET /livez`, `/readyz` | alive; ready to be sent requests |

**Keys.** Choose a new `idempotencyKey` per message and keep it for every try. The same key with the same content gives the answer that was made and does nothing again.

**Errors.** `{ error: { code, message, retryable } }`. A turn that ran answers 200, with `status` and perhaps an `error` in it. With `retryable`, send the same message with the same key again; respect `Retry-After`. `/openapi.json` lists the statuses of each request.

**Limits.** Beside the limits per minute, a node works on `LIMIT_REQUESTS_IN_FLIGHT` requests at once, of which one tenant gets at most `LIMIT_TENANT_REQUESTS_IN_FLIGHT`; what is over gets 503. A customer who waits for a person asks every 4 to 15 seconds, and each question counts: with `LIMIT_CUSTOMER_REQUESTS_PER_MINUTE` below about 30 they are held back. Customers who have not signed in share that number for each address, so many of them waiting behind one address hold each other back. A body must arrive within ten seconds, else 408.

**A plan.** Where a tenant has one whose limit stops, a new request over it is answered with 200, `status: "refused"` and words for the customer, and `/v1/voice/listen` with 429. What is open already can be finished, and a person who is asked for and what is urgent go to people all the same ([Usage and plans](usage-and-plans.md)).

**Failed sign-ins.** After 30 failed tokens in ten minutes from one address at one tenant, further failing tokens from there get 429 in place of 401 and are not recorded one by one. Callers with a valid token and callers without one are served as before; a valid token may wait briefly while others from its address are checked.

## The widget

```html
<script src="https://chat.shop.example/widget.js" data-locale="ar" async></script>
```

`data-locale` (else the page's language), `data-label` (the button) and `data-question` (a first question of at most 300 characters that stands in the field already; the customer sends it or does not) are optional. The site's origin must be on the tenant's list. For customers who are signed in on the site:

```js
window.addEventListener('ameen-chat-ready', () => ameenChat.signIn(async () => (await fetch('/chat-token')).text()));
ameenChat.signOut();   // when the person signs out; a new conversation begins
```

The site's own server makes the token, with an issuer the tenant registered. `ameenChat.open()` and `.close()` do what they say. A site with a content security policy allows the chat host in `script-src` and `frame-src`.

When the service is busy the widget tries three times by itself. Then it says so and shows "Try again", which sends the same message, or the same yes or no, with the same key.

Where the tenant has people who answer, the widget shows below the conversation whether the customer's request waits or somebody has it, and the way out of it. It asks `POST /v1/chat/messages` when the server says so, shows each message once, and marks what a person wrote. A customer who is signed in finds an open request again on another page or device; for somebody who is not, it is lost with the conversation, which the widget does not keep.

The widget is built by `npm run typecheck` into `apps/widget/dist` (`WIDGET_DIR`).

## Tests in a browser

```
npm run test:browser                    # builds, then the widget and the consoles in Chrome, Edge or Chromium
node tools/run-browser-tests.mjs widget # only the files with this in their name; what is built is used
```

It needs an installed browser and no other setting; `BROWSER_PATH` names one at another place. The browser gets an empty profile of its own, and yours is not touched. Without a browser the run says `SKIP`, has exit code 3 and has tested nothing; `REQUIRE_BROWSER=1` makes that a failure. `BROWSER_SLOWER=6` runs the pages six times slower, which finds a test that does not wait for what it reads. `BROWSER_PICTURES=<directory>` keeps a picture of every page that was looked at. `npm run verify` runs the same tests as its stage `browser`. What they look for, and what they do not see, is in decision [0102](../decisions/0102-browser-tests.md).

The demo's page of each tenant is there from right to left as well, with `?lang=ar`.

## Stopping and restarting

Send `SIGTERM`. The node says it is not ready, finishes the turns it runs for up to `SHUTDOWN_GRACE_MS`, and exits with 0. Restart one node at a time and wait for `/readyz`. Give the process longer than the grace time plus some seconds before it is killed. Keep the clocks of the nodes together.

A node that is killed leaves its turns to the others. They can take a turn up when its lease ends, which is at most two minutes later with the default `LIMIT_TURN_TIMEOUT_MS`, and never sooner; until then a repeated message gets `retryable`. If an outside system had been asked already and it is not known whether it acted, the customer is told that the outcome is not known, and it is not asked again.

## Watching

Traces, metrics and these logs can also go to a collector: guide [Telemetry](telemetry.md). Alerts and dashboards for them: guide [Observability](observability.md); what to do when one comes: [runbooks](../runbooks/README.md).

Logs are JSON lines on stderr, with codes and ids and without personal data. `server.alert` (error) means that a record could not be kept: `unreportedLedgerRefusals`, `damagedLedgers`, `failedCheckpoints`, records dropped or not written, `signInsUnrecorded` (a sign-in of staff that the ledger did not take), and `securityEventsLost` (entries removed by retention before a tenant's [SIEM](security-export.md) had them). Look into each. Two alerts are about tenants: `unfinishedWrites`, writes whose outcome nobody knows, and `lateRequests`, data requests past their deadline; the console lists both. They are counted by the caretaker, which goes through all tenants every few minutes; `caretaker.tenant.failed` names one it could not look after. `console.sign_in.failed` says why somebody could not sign in. `server.start.timeout` is a start that did not end, and `store.close.late` a database that did not let go at the stop. `trust.ledger.damaged` names a ledger whose tenant is refused until it is restored or recovered.

## Known limits

- The counters are in the log, at `server.counters()` and among the [metrics](telemetry.md); no endpoint gives them.
- API keys are issued and can be revoked, but no endpoint accepts one yet: the public API is for customers and the admin API for staff.
- The text of an answer arrives as one piece in a stream, because it is checked before it is sent.
- The limits of 0050, 0053 and 0054.
