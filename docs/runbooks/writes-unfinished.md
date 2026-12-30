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

An entry that says **outcome known, receipt not written yet** is another matter: the change ended and the platform knows how, and the ledger could not write its receipt (`"event":"actions.receipt.outstanding"` in the log, with the reason). Record nothing for it; it is refused. Find out why the ledger does not write, most often a signing key or a signing service that is not there ([Signing keys](../guides/signing.md)), and the entry goes with the next look at the list.

An entry that says **its record is damaged, outcome cannot be read** is one whose request record in the store is no longer what the platform wrote. Nothing can be recorded for it; it is refused. Look at what is stored for the tenant (a restore that was cut off, a row somebody changed, a key that does not open it), and in the system itself for what the change did. The entry stays until the record of the request is forgotten after its time, seven days by default, and is then an interrupted write that you record like the others.

## Over

The number is 0. It is also 0 for a tenant that is suspended or deleted, where nobody looks.
