# Model gateway

`@ameen/model-gateway` implements the kernel's `ModelPort` (`generate`, `stream`, `embed`) over the providers an operator configures, and the kernel's `SecretsPort` over the usual secret stores. It depends on `@ameen/kernel` and `@ameen/policy` (for exact decimals). Reasons for the choices: [0021](../decisions/0021-model-providers.md) providers, [0022](../decisions/0022-model-routing-budgets-cache.md) routing, budgets and cache, [0023](../decisions/0023-anonymisation.md) anonymisation, [0024](../decisions/0024-outbound-and-secrets.md) outbound requests and secrets.

## Wiring (in `server` only, outside any tenant's flow)

```ts
const secrets = createSecrets({ adapters: [envSecrets(process.env), fileSecrets({ directory: '/run/secrets' })] });
const gateway = createModelGateway({ config: loadGatewayConfig(json), storage: store.storage, ledger: trust.ledger, identity, secrets, fetcher: fetch });
// gateway.model      implements ModelPort
// gateway.settings   what a tenant may use and spend
// gateway.usage      the usage ledger; gateway.spent(scope), gateway.health()
```

Offline, as with `MODEL_PROVIDER=mock`: `config: offlineGatewayConfig(region)`, without `secrets` and `fetcher`. The mock gives the same answer for the same call, and passes the same steps as a provider.

## Configuration

```json
{
  "currency": { "code": "USD", "minorDigits": 2 },
  "providers": {
    "on-prem": { "kind": "openai-compatible", "endpoint": "https://models.internal.example/v1", "region": "home-1", "credentialRef": "file:model-key" },
    "hosted": { "kind": "anthropic", "endpoint": "https://api.hosted.example", "apiVersion": "2026-10-21", "region": "abroad-1", "credentialRef": "env:HOSTED_MODEL_KEY" }
  },
  "routes": [
    { "id": "large", "provider": "hosted", "model": "example-large", "tier": "large", "price": { "input": "3", "output": "15" }, "features": { "temperature": false, "forcedTools": false } },
    { "id": "small", "provider": "on-prem", "model": "example-small", "tier": "small", "price": { "input": "0.2", "output": "0.6" }, "features": { "schema": "json" } },
    { "id": "vectors", "provider": "on-prem", "use": "embedding", "model": "example-vectors", "tier": "small", "price": { "input": "0.02", "output": "0" } }
  ],
  "tasks": { "plan": ["large", "small"], "compose": ["large", "small"], "classify": ["small"], "embed": ["small"] },
  "limits": { "attempts": 2, "attemptTimeoutMs": 30000, "callTimeoutMs": 60000, "maxOutputTokens": 2048 },
  "cache": { "ttlMs": 600000, "tasks": ["classify"] },
  "defaults": { "personalFields": ["beneficiary", "iban"], "allowedRoutes": ["large", "small", "vectors"], "budgets": { "timeZone": "Asia/Dubai", "daily": { "cost": "20.00" }, "monthly": { "tokens": 30000000 } } }
}
```

- **Provider kinds:** `mock`, `openai-compatible`, `azure-openai` (the route's `model` is the deployment), `anthropic`, `google`. `azure-openai` and `anthropic` need `apiVersion`. `credentialRef: "none"` is for a server without a credential. Google's endpoint includes the version, such as `/v1beta`.
- **Region:** where the provider processes data; a route can override it. Without one, tenants that restrict residency cannot use the route.
- **Prices** are per million tokens, as decimal text.
- **Features** say what the model behind a route takes: `tools`, `forcedTools`, `schema`, `temperature`, `maxTemperature`, `maxStops`, `outputWithTools`. The last three of these have a careful default for each family ([0021](../decisions/0021-model-providers.md)). Three more are sent only when you give them: `effort`, how much the model is to think, in its provider's own word; `effortField`, for `openai-compatible` and `azure-openai`: `reasoning_effort` (the default) or `reasoning.effort`; and `maxTokensField`, for a model that needs another name than its provider's entry says ([0094](../decisions/0094-differences-between-models-of-one-family.md)). A temperature above the maximum is lowered; a call that needs anything else the route cannot do does not use it (`no_capable_route` when none is left).
- **`defaults`** is what a tenant has without settings of its own, and the most its own can give it. `tenants: { "demo-bank": { … } }` sets the same for one tenant. It includes the time zone in which its days begin.
- **`personalFields`** in `defaults` or `tenants` adds names of fields that hold personal data. The built-in list has no words of a single industry, so a deployment that meets such fields names them here, as above.
- **Tasks** name tiers, the preferred first. A task that is not listed is refused.
- Every problem is reported with its path. A credential in place of a reference is refused and not repeated.

## Bringing in a new model

A route that is added to or changed in the file of `MODEL_ROUTES` serves nobody until its model was examined and promoted. At a start the log says `models.route.not_in_service` for each. At the first start of a deployment, or the first one after an upgrade from a version without this, the store has no inventory of models and the server does not start until you say what holds:

- `MODEL_FIRST_START=adopt`: the routes that are configured are in service, unexamined, on record.
- `MODEL_FIRST_START=empty`: none is. The engine works without a model until one was examined and promoted.

Set it for one node, for one start, and remove it. If the server says that the ledger tells of models and the store has no inventory, part of the store is missing: restore it as a whole, or use `empty`. `STORE=memory` and `MODEL_PROVIDER=mock` need no setting.

1. Add the route, beside the one it is to replace, and restart the nodes.
2. In the platform's console, **Models**: name the new model and the route it replaces, then **Examine**. The evaluation sets of every loaded pack run in memory, with this model alone and with the one in service. A model that falls short is rejected; the report names the cases.
3. Ask for `shadow`, then `canary`, then `promoted`. A second person approves each. The console says what the next stage still wants for.
4. A promoted model may propose changes to customers (L3), for tenants and actions whose ceiling allows it. This ends when a pack, the engine or the route changes: examine the new state to have it again. A model that was adopted may not.
5. **Take back** needs one person. A canary that does worse takes itself back and logs `models.canary.rolled_back`.

```json
"rollout": {
  "minTenants": 3,
  "shadow": { "share": 0.1, "minSamples": 100, "minAgreed": 0.7, "dailyTokens": 1000000, "dailyCost": "5" },
  "canary": { "share": 0.05, "minSamples": 100, "slowMs": 8000,
    "margins": { "failed": 0.05, "slow": 0.1, "empty": 0.05, "unplaced": 0.1, "ungrounded": 0.05 } }
}
```

These are the defaults, but for `dailyCost`, which has none. A step needs samples of `minTenants` tenants, or of all where there are fewer. A rollout keeps the settings that held when its shadow began. Only `minTenants` can be lowered for one under way, by a restart with the lower number; the report says so. A trial that is in one stage for a week logs `models.trial.standing`: lower that number, or take the model back. One whose report does not verify logs `models.trial.resting`. Set `SIGNING_KEY_REF`: with a temporary key the reports cannot be checked after a restart, and the model has to be examined again. Why it is so: decisions 0086 and 0087.

## Trying a real model

`npm run evals:real` asks a hosted model everything the packs are examined with, in English and Arabic, with the attacks and with sentences nobody tuned for. It costs money. All data in it is invented. It is not part of `verify`. Why it is so: decision [0093](../decisions/0093-a-real-model-is-examined-by-a-command.md).

1. **Have a key** in a variable of your terminal, or in a file outside the repository with a line `OPENAI_API_KEY=...`. Give the command the *name* of the variable, never the key.
2. **See what it would cost.** Nothing is sent:

   ```
   npm run evals:real -- --route openai-mini --price-in <usd> --price-out <usd>
   ```

   Prices are in USD per million tokens; look them up on the provider's page. The routes for Claude in `tools/real-models.json` have theirs.
3. **Take a cheap first look** at 30 cases, spread over packs, sets and languages:

   ```
   npm run evals:real -- --route openai-mini --price-in <usd> --price-out <usd> --key OPENAI_API_KEY --key-file D:\keys\ameen.txt --sample 30 --yes
   ```

   If the provider refuses the requests, the settings of the route do not fit the model: see `features` above.
4. **Run all of it**: the same without `--sample`.
5. **Measure it with L3** only for a model that is to propose changes: add `--l3`. Without it the model may say which change a customer asks for, and gives no value. The estimate, the table and the report say which it was.
6. **Compare two models**: `npm run evals:real -- --compare <report A> <report B>`.

| Route | Way | Variable, when `--key` is not given |
|---|---|---|
| `openai-mini` | OpenAI directly | `OPENAI_API_KEY` |
| `openrouter-haiku`, `openrouter-sonnet` | OpenRouter | `OPENROUTER_API_KEY` |
| `anthropic-haiku`, `anthropic-sonnet` | Anthropic directly | `AMEEN_ANTHROPIC_KEY` |

For another model use `--model` with both prices (the price in the file is that of the model in the file) and, if needed, `--endpoint`, or a file of your own with `--routes`.

**Limits.** `--limit` (1 USD) is for all runs together: what was spent is kept in `.ameen/real-models/spent.jsonl` in your home directory. More than 5 USD needs `--over-five` as well. `--calls` (1000) and `--minutes` (30) are for one run. The run ends before a call that could pass a limit. The limit is only as right as the prices you give, and a price of 0 is refused. Set a limit at the provider too.

**What it says.** `PASSED` only when every case was measured and every pack passed. `SAMPLE` and `PARTIAL` are never a pass: a partial report lists what was not measured and why. An attack the model never came to is not measured either: it is counted under `not met`, named in the reasons, and makes the run partial. Ctrl+C ends a run with such a report. The end code is 0 for a pass or an estimate, 1 for a failure, 2 for a sample or a partial run. The table and the report, a JSON file beside the book, have for each pack, set and language the cases that failed, tokens, cost, and seconds for an answer. The sentences nobody tuned for have no expected answer: the table says `read them`, and lists where each one was taken.

A pass here is a finding for you. It does not bring a model into service: for that, a deployment examines it itself, as described above.

## What a tenant decides

`gateway.settings.put(scope, settings, { by, ifVersion })` needs `models.manage` and is recorded in the ledger. Settings: `allowedRoutes`, `budgets` (or `"unlimited"`), `maxOutputTokens`, `maxOutputBytes`, `taskOutputTokens`, `cache`, `personalFields`. All of these take away from what the operator gave: fewer routes, lower budgets, lower caps. `"*"` and `"unlimited"` mean everything the operator allows, a higher number changes nothing, `cache: false` switches the response cache off, `cache: true` does not switch it on where the operator said `false`, and `budgets.timeZone` is refused. `get` returns what holds (`settings`) and what the tenant wrote (`own`).

## What happens to a call

1. The tenant comes from the running flow. The request is checked.
2. Routes that the tenant's list, its residency or the call's needs rule out are left out.
3. Personal data is replaced (unless `privacy.anonymiseModelInput` is `false`), and the finished body is looked at again before it is sent.
4. For each remaining route: the cache, then the budget, then up to `attempts` attempts. A route that does not fit the budget is passed over for the next one.
5. The answer is checked, the real values are put back, the use is settled and recorded.

| Error | When |
|---|---|
| `residency_violation` | Only routes in other regions could serve the call |
| `budget_exhausted` | No permitted route fits what is left |
| `policy_denied` | No route is on the tenant's list, or the tenant is suspended |
| `credential_missing`, `rate_limited`, `timeout`, `unavailable` | What the last route failed with |
| `validation_failed` | The request, or an output schema with a keyword that cannot be checked |
| `forbidden` | Personal data was still found in the finished body |

`details.reason` says more, in the gateway's own words. Each refusal is a `model.refused` entry in the ledger.

**For callers**

- **Fields in tool data** are personal when a word of their name says so (`name`, `recipient`, `address`, `phone`, `account`, `birth`, …; the rule and the list are in decision 0023). This holds in results that are JSON text too. A tool definition can be exact: `personalFields: ['seat']` adds fields, `plainFields: ['balance', 'productName']` says that a field holds nothing personal, so its numbers reach the model as they are (except one that passes as a payment card). Neither the tenant nor a tool can take away what the operator or the tenant added.
- **Numbers of nine digits or more** reach the model as placeholders: balances in minor units, times in milliseconds, long order numbers. The model cannot compare or add them. Declare such a field in `plainFields`, or give the tool's result a shorter form. JSON numbers with a real fraction are left alone; `5.0` and `5e0` count as 5. In text, short groups with only spaces between them (`sizes 38 40 42 44 46`) look like a phone number and are replaced: return a JSON list, or use commas.
- Tool-call arguments are an object and nothing more: they are **not** checked against the tool's schema here. The action gateway does that.
- Give the names you know: `personalValues: [customer.name]`, as full names of at least three characters, or two in scripts such as Chinese and Korean (`personal_value_too_short` otherwise; leave out a name that has nothing longer). **Only verified identity values, never profile text a customer chose**: a value that equals a sentence of the instructions removes that sentence. Names in free text have no form to find them by. The whole value is replaced everywhere; its single words only in messages and tool data.
- **Instructions stay as written.** The system text, tool descriptions and schemas are changed only by what has the form of personal data and by whole `personalValues`, never by what a tool returned. A field such as `name` or `owner` is replaced where it stands and not looked for elsewhere; `fullName`, `firstName`, `surname`, `address`, fields in `personalFields` and long numbers are looked for in messages and tool data too.
- Return one JSON value from a tool, not a line for each object: only a whole JSON value is read by its field names.
- Card numbers are caught in the forms listed in decision 0023, not in every form; a phone number written like a decimal or after a time (`612.345 678.9`) and `612 - 345 - 678` are not found. See decision 0023 for what is and is not found.
- A stream may fail after it has given some text; it is then not repeated. With `output`, a stream gives no text, only the checked result in `done`. If `done` has `finishReason: 'filtered'`, discard the text shown before.
- `finishReason: 'length'`: the answer was cut; there are no tool calls and no `structured`.
- Output schemas may use `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, lengths, counts, bounds and annotations. Not `pattern`, `$ref`, `oneOf` or `allOf`.
- At most 64 tool calls in one answer, and answers nested at most 64 deep.
- Leaving a stream early closes the connection to the provider. The largest possible use stays counted.

## When a budget record is damaged

Calls of the tenant are refused with `budget_unreadable` until the period of the damaged part ends (the day, or the month). To end it earlier, an operator deletes the entry `spent` in the namespace `model.budget` of that tenant (`storage.kv.delete(scope, 'model.budget', 'spent')`). Day and month then begin at zero; what was spent is still in the usage ledger.

A provider that reports more tokens than the call can have used, or counts that are no counts, is not believed: the most the call can have used is counted, the usage event has `anomaly`, and the ledger has `model.usage_anomaly`. Look at that provider.

## Secrets

Configuration holds references. A value is read when it is needed and is never logged, stored or put in an error. Where it goes:

- A provider's key, a token for a store, and a Vault token go in one header of the request they are for.
- Three sign-ins take a secret in the **body** of the sign-in request: Vault's AppRole (`secret_id`), Azure workload identity (`client_assertion`) and Google federation (`subjectToken`). A proxy that logs bodies on the way to those three addresses would log them.
- AWS secret keys are not sent: they sign. A session token goes in a header.
- The values of a remote store are kept in this process's memory for `keepMs`.

| Reference | Adapter |
|---|---|
| `env:NAME` | `envSecrets(process.env)` |
| `file:path` | `fileSecrets({ directory })` |
| `azure-kv:vault/secret[/version]` | `azureKeyVaultSecrets({ vaults, signIn })` |
| `aws-sm:name[#field]` | `awsSecretsManagerSecrets({ region, signIn })` |
| `gcp-sm:project/secret[/version]` | `googleSecretManagerSecrets({ projects, signIn })` |
| `vault:mount/path#field` | `vaultSecrets({ url, signIn })` |

The last four also take `fetcher`, `clock` and `wait` (`runtimeWait`). Schemes other than `env` and `file` must also be enabled in `secrets.schemes`, and passed to `loadGatewayConfig(json, { secretSchemes })`.

- **Rotation:** values of remote stores are kept for `keepMs` (5 minutes). A key that a provider refuses is read again at once.
- **Tenants** can use a reference only under the prefix the operator sets: `createSecrets({ adapters, tenantPrefixes: { vault: 'kv/tenants/{tenant}/' } })`. Without a prefix for a scheme, tenants cannot use it.

## Settings of a tenant

`settings.preview(scope, wanted)` says whether a change only tightens. The control plane lets one person tighten and asks two for anything else (decision [0061](../decisions/0061-which-changes-need-a-second-person.md)).

## Tests

`packages/model-gateway/tests/fixtures/` has, for each provider family, what is sent and what comes back, each with its origin. None was recorded from a live service: each provider family and each sign-in to a secret store needs an exchange with the real one before production.
