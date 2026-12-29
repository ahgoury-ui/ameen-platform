# Changes with an unknown outcome

**Alert:** `AmeenWritesUnfinished`. **Customers notice:** they were told that the outcome is not known. A payment or a booking may have been made or not.

The platform never sends such a change again. Somebody has to look.

## Look

```promql
max by (ameen_tenant_id) (ameen_actions_unfinished)
```

```
log '"event":"actions.unfinished"'
```

## Do

1. In the console of the tenant, **Conversations**, the list of actions with an unknown outcome: which action, when, for which reference.
2. Look **in the system itself** whether it was carried out. Do not guess, and do not carry it out a second time.
3. Record there what you found. It needs the role `operations` or `tenant_admin`.
4. If the customer waits, tell them.

Many at once mean that a system stopped answering while it was asked: [Actions are failing](actions-failing.md).

## Over

The number is 0. It is also 0 for a tenant that is suspended or deleted, where nobody looks.
