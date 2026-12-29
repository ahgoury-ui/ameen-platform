# Actions are failing

**Alert:** `AmeenActionsFailing`. **Customers notice:** the assistant cannot look something up or change it, and says so.

## Look

Which action, and why?

```promql
sum by (ameen_tenant_id, gen_ai_tool_name, error_type) (increase(ameen_action_requests_total{ameen_action_outcome="failed"}[1h]))
```

`custom` stands for the actions a tenant made itself; which one it was is in the console of the tenant under **Audit**.

## Do

| Reason | What to do |
|---|---|
| `timeout`, `unavailable` | The system of the tenant does not answer. Tell them, with the action and the time |
| `credential_missing` | The secret is gone or its place has changed. Put it back where the connection says: console, **Connections** |
| `address_refused` | The address leads to a place that is not allowed. If that is right, the operator allows it in the settings: guide [Server](../guides/server.md) |
| Answers that do not fit | The system was changed. The tenant connects it again: console, **Connect a system** |
| The system does harm | Take the connection out of force: console, **Connections**. One person may, and it works at once |

Writes that were interrupted are never sent again by themselves: [Changes with an unknown outcome](writes-unfinished.md).

## Over

Fewer than one in five fails for 15 minutes.
