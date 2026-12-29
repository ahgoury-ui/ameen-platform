# A ledger is damaged

**Alert:** `AmeenLedgerDamaged`. **Customers notice:** what has to be recorded is refused for this tenant, so no change is carried out.

The records of a tenant are not what was written. That can be a fault of a disk or a restore, or somebody who changed the database. **Take it for the second until you know.** Change nothing in the database and restart nothing yet: what a running server remembers can be evidence.

## Look

```
log '"event":"trust.ledger.damaged"'
```

`ledger` names the tenant (`tenant/…`) or the platform itself (`platform`). In the console of the operator, **Tenants**, the state of its ledger says what does not fit and from which record on.

## Do

1. Tell the person who is responsible for security. Write down when it was found, and who had access to the database since the last checkpoint that holds.
2. Keep a copy of the database as it is, before anything else is done.
3. Is there a backup that verifies? Restore it: guide [Deploy](../guides/deploy.md), "Backup and restore".
4. If not: two people of the operator decide to go on with the damage on record: guide [Control plane](../guides/control-plane.md), "When something went wrong".

An export of the ledger that was kept elsewhere can be checked without the platform:

```
npm run verify:ledger -- demo-shop.jsonl --keys keys.json --ledger tenant/demo-shop
```

## Over

The state of the ledger says that it verifies, and the tenant's changes are carried out again. The alert ends after 15 minutes, whether or not it was seen to: only the state of the ledger counts.
