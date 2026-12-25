# Server, web channel and widget

`@ameen/server` is one process of the platform: it reads the configuration, gives the modules to each other, serves the public API and the widget, runs the worker, and stops without losing a turn. Decisions 0049 to 0055.

## Try it

```
npm ci
npm run start:demo       # http://localhost:8090 has a page per demo tenant, each with the widget
npm run e2e              # the same, as a script without a browser
```

`demo-bank`, `demo-hotel`, `demo-shop` and `demo-clinic` are served at `http://<tenant>.localhost:8080`, offline, from the packs' fixtures. Try "cancel order DS-20417" with `demo-shop` after "Sign in". Browsers resolve `*.localhost` by themselves. Refused in production.

## Start it

`npm start`, or `node tools/serve.mjs` where everything is built. Configuration is by environment variables ([kernel guide](kernel.md)). For production at least:

| Variable | Value |
|---|---|
| `APP_ENV` | `production` |
| `STORE`, `STORE_URL_REF` | `postgres`, `env:DATABASE_URL`. Run `npm run migrate` with the owner role first ([store guide](store.md)) |
| `SIGNING_KEY_REF` | `file:signing-key.json` with `SECRETS_DIR` set to its directory, or `env:` or a reference into a secret store. Made by `node tools/make-signing-key.mjs > <file>`; the same for every node |
| `PACKS_TRUSTED_KEYS` | file with the public keys that sign packs |
| `MODEL_PROVIDER`, `MODEL_ROUTES` | a provider, and the file that has it ([model gateway guide](model-gateway.md)) |
| `SETTINGS_PATH` | the operator's settings, below |
| `TRUSTED_PROXIES` | addresses or CIDR ranges of the proxies in front, or `none` if clients connect directly. Production does not start without it. With `none` behind a proxy, all clients count as one address |

`ROLE`: `all` does everything; `edge` serves requests; `worker` runs jobs and serves only `/livez` and `/readyz`. At least one node must be `all` or `worker`.

A deployment whose settings are unsafe or incomplete does not start, and says everything that is wrong at once.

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
  "reservedHosts": ["admin.example"],
  "requiredConsent": ["service"]
}
```

`outbound` lists private or plain addresses that connectors and key sets may reach; public `https` addresses need no entry. A scheme in `secretStores` must also be in `SECRET_SCHEMES`.

### Per tenant

`modules.web.set(scope, { origins, timeZone, limits }, by)`: the sites that may embed the widget and call the API, the time zone for dates a customer gives, and limits lower than the deployment's. The host name is bound with `modules.identity.hosts.bind`. Until the control plane (WP10) this is done in code, as `tools/lib/demo.mjs` does.

Retention runs as jobs: schedule it per tenant with `schedulePurge` ([trust guide](trust.md)); the worker does them.

## Public API

`GET /openapi.json` describes it. The tenant is the one of the host name. A customer signs in with a bearer token of one of the tenant's issuers; without a token a tenant may allow customers who are not known.

| Request | |
|---|---|
| `POST /v1/disclosure` | opens a session, says that this is an AI system, and names consents that are needed |
| `POST /v1/chat` | one message: `{ sessionId, idempotencyKey, locale?, input: { kind: "text", text } }`, or a button: `{ kind: "ui_action", actionId, value }` with the `value` the button had |
| `POST /v1/chat/stream` | the same, as server-sent events: `status`, `text`, `ui`, then `done` with the whole answer, or `error`. A stream that ends with neither was cut off |
| `POST /v1/chat/confirm` | yes or no: `{ sessionId, idempotencyKey, question, accepted }`, or `token` in place of `question` |
| `GET`, `POST /v1/consent` | the consents of the customer, and giving or withdrawing one |
| `GET /livez`, `/readyz` | alive; ready to be sent requests |

**Keys.** Choose a new `idempotencyKey` per message and keep it for every try. The same key with the same content gives the answer that was made and does nothing again.

**Errors.** `{ error: { code, message, retryable } }`. A turn that ran answers 200, with `status` and perhaps an `error` in it. With `retryable`, send the same message with the same key again; respect `Retry-After`. `/openapi.json` lists the statuses of each request.

**Limits.** Beside the limits per minute, a node works on `LIMIT_REQUESTS_IN_FLIGHT` requests at once, of which one tenant gets at most `LIMIT_TENANT_REQUESTS_IN_FLIGHT`; what is over gets 503. A body must arrive within ten seconds, else 408.

**Failed sign-ins.** After 30 failed tokens in ten minutes from one address at one tenant, further failing tokens from there get 429 in place of 401 and are not recorded one by one. Callers with a valid token and callers without one are served as before; a valid token may wait briefly while others from its address are checked.

## The widget

```html
<script src="https://chat.shop.example/widget.js" data-locale="ar" async></script>
```

`data-locale` (else the page's language) and `data-label` (the button) are optional. The site's origin must be on the tenant's list. For customers who are signed in on the site:

```js
window.addEventListener('ameen-chat-ready', () => ameenChat.signIn(async () => (await fetch('/chat-token')).text()));
ameenChat.signOut();   // when the person signs out; a new conversation begins
```

The site's own server makes the token, with an issuer the tenant registered. `ameenChat.open()` and `.close()` do what they say. A site with a content security policy allows the chat host in `script-src` and `frame-src`.

When the service is busy the widget tries three times by itself. Then it says so and shows "Try again", which sends the same message, or the same yes or no, with the same key.

The widget is built by `npm run typecheck` into `apps/widget/dist` (`WIDGET_DIR`).

## Stopping and restarting

Send `SIGTERM`. The node says it is not ready, finishes the turns it runs for up to `SHUTDOWN_GRACE_MS`, and exits with 0. Restart one node at a time and wait for `/readyz`. Give the process longer than the grace time plus some seconds before it is killed. Keep the clocks of the nodes together.

A node that is killed leaves its turns to the others. They can take a turn up when its lease ends, which is at most two minutes later with the default `LIMIT_TURN_TIMEOUT_MS`, and never sooner; until then a repeated message gets `retryable`. If an outside system had been asked already and it is not known whether it acted, the customer is told that the outcome is not known, and it is not asked again.

## Watching

Logs are JSON lines on stderr, with codes and ids and without personal data. `server.alert` (error) means that a record could not be kept: `unreportedLedgerRefusals`, `damagedLedgers`, `failedCheckpoints`, and records dropped or not written. Look into each. `server.start.timeout` is a start that did not end, and `store.close.late` a database that did not let go at the stop. `trust.ledger.damaged` names a ledger whose tenant is refused until it is restored.

## Known limits

- No endpoint yet for administration, the switch or the counters (WP10); the counters are in the log and at `server.counters()`.
- API keys work in `@ameen/identity`, but the server takes no pepper for them yet; nothing issues keys before WP10.
- The text of an answer arrives as one piece in a stream, because it is checked before it is sent.
- The limits of 0050, 0053 and 0054.
