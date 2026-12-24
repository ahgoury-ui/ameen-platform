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
  "defaults": { "allowedRoutes": "*", "budgets": { "timeZone": "Asia/Dubai", "daily": { "cost": "20.00" }, "monthly": { "tokens": 30000000 } } }
}
```

- **Provider kinds:** `mock`, `openai-compatible`, `azure-openai` (the route's `model` is the deployment), `anthropic`, `google`. `azure-openai` and `anthropic` need `apiVersion`. `credentialRef: "none"` is for a server without a credential. Google's endpoint includes the version, such as `/v1beta`.
- **Region:** where the provider processes data; a route can override it. Without one, tenants that restrict residency cannot use the route.
- **Prices** are per million tokens, as decimal text.
- **Tasks** name tiers, the preferred first. A task that is not listed is refused.
- Every problem is reported with its path. A credential in place of a reference is refused and not repeated.

## What a tenant decides

`gateway.settings.put(scope, settings, { by, ifVersion })` needs `models.manage` and is recorded in the ledger. Settings: `allowedRoutes`, `budgets` (or `"unlimited"`), `maxOutputTokens`, `maxOutputBytes`, `taskOutputTokens`, `cache`. A tenant without settings has `defaults`.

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

- Give the names you know: `personalValues: [customer.name]`. Names in free text have no form to find them by. See decision 0023 for what is and is not found.
- A stream may fail after it has given some text; it is then not repeated. With `output`, a stream gives no text, only the checked result in `done`. If `done` has `finishReason: 'filtered'`, discard the text shown before.
- `finishReason: 'length'`: the answer was cut; there are no tool calls and no `structured`.
- Output schemas may use `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, lengths, counts, bounds and annotations. Not `pattern`, `$ref`, `oneOf` or `allOf`.
- Leaving a stream early closes the connection to the provider. The largest possible use stays counted.

## Secrets

Configuration holds references. A value is read when it is needed, is only ever in the header that carries it, and is never logged, stored or put in an error.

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

## Tests

`packages/model-gateway/tests/fixtures/` has, for each provider family, what is sent and what comes back, each with its origin. None was recorded from a live service: try each family against the real one before production.
