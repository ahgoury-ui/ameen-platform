# Models are failing

**Alerts:** `AmeenModelNotAnswering`, `AmeenModelsSteppingIn`. **Customers notice:** simpler or later answers. Where another model steps in, often nothing.

## Look

```promql
sum by (gen_ai_provider_name, gen_ai_request_model, error_type) (increase(ameen_model_calls_total{ameen_model_outcome="failed"}[1h]))
```

Has a model that is new in service something to do with it?

```
log '"event":"models.'
```

## Do

| Reason | What to do |
|---|---|
| `timeout`, `unavailable` | The provider. Look at its status page. Other routes step in by themselves |
| `rate_limited` | The quota of your account there is reached. Have it raised, or let more go to another route |
| `credential_missing`, `unauthenticated` | The key is gone or has run out. Put a new one where `credentialRef` of the route says; it is read again within five minutes; one that is given to the servers as a variable needs a restart |
| It began when a model was brought in | Take it back: console of the operator, **Models**. One person may |
| No model answers at all | The switch on **Overview** to `safe`: customers get answers that need no model |

## Over

Calls are answered by the first choice again. Look at the dashboard "Ameen: models and cost" for an hour.
