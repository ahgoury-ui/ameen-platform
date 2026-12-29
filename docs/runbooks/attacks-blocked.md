# Many attacks

**Alert:** `AmeenAttacksBlocked`. **Customers notice:** nothing. The messages were refused before a model saw them.

Blocked attacks do no harm by themselves. So many say that somebody is trying, and may find a way that is not blocked.

## Look

```promql
sum by (ameen_tenant_id, ameen_channel, ameen_check_reason) (increase(ameen_checks_total{ameen_check_name="input", ameen_check_result="rejected"}[1h]))
```

In the console of the tenant, **Conversations**: one conversation or many, signed in or not? And did anything unusual get **through**: answers held back, actions refused?

```promql
sum by (ameen_tenant_id, ameen_action_outcome) (increase(ameen_action_requests_total{ameen_action_outcome=~"denied|declined"}[1h]))
```

## Do

| What you see | What to do |
|---|---|
| One customer who signed in | The tenant decides what to do about the account |
| Many who did not sign in | Lower the limits of the channel: console, **Tenant**. In a hard case let only those write who signed in |
| Something got through | The switch on **Overview** to `safe`, now. Then tell the person who is responsible for security |
| Ordinary questions are blocked | No attack but a fault of ours. Keep the ids of the turns and report it |

## Over

Fewer than 50 an hour.
