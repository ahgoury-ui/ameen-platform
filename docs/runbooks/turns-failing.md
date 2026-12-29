# Turns are failing

**Alerts:** `AmeenTurnsFailingFast`, `AmeenTurnsFailingSlowly`, `AmeenRequestsFailing`. **Customers notice:** they are told that something went wrong, or get no answer.

A job of a queue that fails on several tries counts one failure **for each try**. Few turns with many tries can fire the alert: the log tells them apart by `turnId`.

## Look

1. Are the servers there, and is one restarting?

```
nodes
log '"event":"server.start'
```

2. Which reason, and is it one tenant or all?

```promql
sum by (ameen_tenant_id, error_type) (increase(gen_ai_invoke_agent_duration_seconds_count{error_type!=""}[1h]))
```

3. What the servers say of requests and jobs:

```
log '"event":"http.request.failed"'
log '"event":"worker.job.failed"'
log '"event":"store.background_failure"'
```

## Do

| What you see | What to do |
|---|---|
| `unavailable` or `internal` everywhere, and lines of the third question | The database. Look at it with its own tools; the servers go on by themselves when it answers |
| It began with a new release | Go back to the one before: guide [Deploy](../guides/deploy.md) |
| The alert on models has come too | [Models are failing](models-failing.md) |
| A server is missing or restarts again and again | It stopped during turns; others end them where they can. Look why with `nodes`: too little memory is the usual cause |
| One tenant only | Its packs or its systems: console of the operator, **Releases**; console of the tenant, **Audit** |
| Nothing helps, and wrong answers are worse than none | The switch on **Overview**: `safe` answers without models and writes, `stopped` refuses. One person may |

## Over

The share of failed turns is below the objective for an hour. The alert ends by itself.
