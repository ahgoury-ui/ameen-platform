# Answers are late

**Alert:** `AmeenTurnsLate`. **Customers notice:** they wait. Late is more than 12.8 seconds.

## Look

What takes the time: a model, a system of the tenant, or the search?

```promql
histogram_quantile(0.95, sum by (le, gen_ai_request_model) (rate(gen_ai_client_inference_duration_seconds_bucket[30m])))
```

```promql
histogram_quantile(0.95, sum by (le, ameen_tenant_id, gen_ai_tool_name) (rate(gen_ai_execute_tool_duration_seconds_bucket[30m])))
```

```promql
histogram_quantile(0.95, sum by (le, ameen_tenant_id) (rate(gen_ai_retrieval_duration_seconds_bucket[30m])))
```

None of them? Then the servers or the database have too much to do:

```
nodes
log '"event":"worker.turn.resumed"'
```

With traces, open a slow `invoke_workflow` of the tenant: its longest child is the answer.

## Do

| What you see | What to do |
|---|---|
| One model is slow | [Models are failing](models-failing.md) |
| A system of a tenant is slow | Tell the tenant which action. The operator cannot make it faster |
| Resumed turns | A node stopped, and another ended its turns: their time holds both. See why it stopped |
| Everything is a little slower | More servers, or a larger database |

## Over

Three in ten late answers have become one in twenty, over six hours. The alert ends sooner than the objective is met again.
