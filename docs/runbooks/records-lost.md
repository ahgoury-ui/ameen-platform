# Something could not be recorded

**Alert:** `AmeenRecordsLost`. **Customers notice:** nothing. But something happened that is on no record, or a checkpoint is missing.

## Look

`ameen_incident` in the alert says what:

| Incident | Meaning |
|---|---|
| `failedCheckpoints` | The ledger was not signed in time. The next one signs for all that came since |
| `identityRecordsDropped`, `serverRecordsDropped` | More refusals at once than are written one by one. Often somebody is trying: [Many attacks](attacks-blocked.md) |
| `identityRecordsFailed`, `serverRecordsFailed`, `serverRefusalsUnrecorded` | The database took no record of a refusal |
| `signInsUnrecorded` | Somebody of the staff signed in or out, and the ledger did not take it |

```
log '"event":"server.alert"'
log '"event":"trust.checkpoint.failed"'
log '"event":"console.sign_in.unrecorded"'
```

## Do

1. Look at the database: is it full, or did it not answer at that time?
2. Note the time and the tenant. What is lost stays lost; the log has the lines that are left, so keep the log of that hour.
3. A checkpoint that fails again and again: the signing key cannot be used. See `reason` in its line, and guide [Trust](../guides/trust.md).

## Over

No new incident for 15 minutes.
