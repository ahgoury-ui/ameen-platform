# Runbooks

What to do when an alert of the platform comes, at night too. Each alert names its page here. A page says what customers notice, what to look at, what to do, and when it is over. The alerts and how to install them: guide [Observability](../guides/observability.md).

| Alert | Page |
|---|---|
| `AmeenTurnsFailingFast`, `AmeenTurnsFailingSlowly`, `AmeenRequestsFailing` | [Turns are failing](turns-failing.md) |
| `AmeenTurnsLate` | [Answers are late](turns-late.md) |
| `AmeenActionsFailing` | [Actions are failing](actions-failing.md) |
| `AmeenWritesUnfinished` | [Changes with an unknown outcome](writes-unfinished.md) |
| `AmeenModelNotAnswering`, `AmeenModelsSteppingIn` | [Models are failing](models-failing.md) |
| `AmeenBudgetSpent` | [A budget is spent](budget-spent.md) |
| `AmeenLedgerDamaged` | [A ledger is damaged](ledger-damaged.md) |
| `AmeenRecordsLost` | [Something could not be recorded](records-lost.md) |
| `AmeenDataRequestsLate` | [A data request is late](data-requests-late.md) |
| `AmeenAttacksBlocked` | [Many attacks](attacks-blocked.md) |
| `AmeenSecurityExportFailing`, `AmeenSecurityEventsLost` | [Security events do not arrive](security-export-failing.md) |
| `AmeenNothingHeard`, `AmeenTelemetryLost` | [Nothing is heard](nothing-heard.md) |

`page` means now, `ticket` means the next working day.

## First, once in your shell

Paste the block of your deployment. The pages use `log` and `nodes`. `log` shows the newest 20 lines of the last hour in which a text stands; a longer time is `SINCE=6h`. In a cluster the lines of all servers are put in order of time.

A cluster (guide [Deploy](../guides/deploy.md)). After a change of colour, put what serves now in the place of `ameen`:

```
serves=${serves:-ameen}
log() { kubectl --namespace ameen logs --selector "app.kubernetes.io/instance=$serves" --since="${SINCE:-1h}" --tail=-1 --max-log-requests=50 | grep -F -- "$1" | sort | tail -n 20; }
nodes() { kubectl --namespace ameen get pods --selector "app.kubernetes.io/instance=$serves"; }
```

One machine with Compose, in `deploy/compose`:

```
log() { docker compose logs --no-log-prefix --since "${SINCE:-1h}" server | grep -F -- "$1" | tail -n 20; }
nodes() { docker compose ps; }
```

One machine with systemd:

```
log() { journalctl --unit ameen --since "-${SINCE:-1h}" --output cat | grep -F -- "$1" | tail -n 20; }
nodes() { systemctl status ameen --no-pager --lines 0; }
```

The log and the figures hold no message and no name of a customer. Keep it so in the notes of an incident: write ids of tenants and turns.
