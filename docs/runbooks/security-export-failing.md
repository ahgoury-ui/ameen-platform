# Security events do not arrive

**Alerts:** `AmeenSecurityExportFailing`, `AmeenSecurityEventsLost`. **Customers notice:** nothing. The security team of the tenant does not see what happens.

While it fails, nothing is lost: the events wait in the ledger. They are lost only when retention removes records before they were sent, and then the ledger says so (`security.export.gap`).

## Look

```promql
max by (ameen_tenant_id) (ameen_security_export_failing_seconds)
```

In the console of the tenant, **Security events**: since when, why, and up to which record it was delivered. If it says `off`, the export was switched off less than a day ago and its last events cannot be brought; the alert ends by itself within that day.

```
log '"event":"security_export.'
```

## Do

| Why it failed | What to do |
|---|---|
| `answered_401`, `answered_403` | The secret has changed or run out. Put the new one where the reference says. It is read again by itself |
| `answered_413` | A request was too large. It is tried again in smaller parts by itself |
| `answered_…`, `timeout`, `unreachable` | The system of the tenant. Tell them; it is tried again every five minutes |
| `address_refused` | The address leads to a place that is not allowed. The operator allows an inner one in the settings: guide [Security events](../guides/security-export.md) |
| `credential_missing`, `secret_not_for_tenant` | There is no secret at the reference |
| `ledger_damaged` | [A ledger is damaged](ledger-damaged.md) |

For `AmeenSecurityEventsLost`: tell the tenant from which record on events are missing. Until the retention took them away they were in the ledger; an export of it or a backup may still have them.

## Over

The page of the tenant says `delivering`, and the figure is 0.
