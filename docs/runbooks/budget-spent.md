# A budget is spent

**Alert:** `AmeenBudgetSpent`. **Customers notice:** the assistant answers without models, or hands over to a person, until the day or the month is over.

## Look

```promql
sum by (ameen_tenant_id, ameen_model_currency) (increase(ameen_model_cost_total[24h]))
```

In the console of the tenant, **Cost**: which limit was reached, and which day, model and channel used it.

## Do

| What you see | What to do |
|---|---|
| More customers than planned | Decide with the tenant on a higher limit: console, **Models**. A second person approves. Above the limit of the operator only the operator can go |
| One conversation or one hour stands out | Somebody may be doing it on purpose: [Many attacks](attacks-blocked.md). Lower the limits of the channel first |
| The reason is `budget_unreadable` | A record is damaged and not spent: guide [Model gateway](../guides/model-gateway.md) |

## Over

Calls are answered again: after the change took effect, or when the period ends.
