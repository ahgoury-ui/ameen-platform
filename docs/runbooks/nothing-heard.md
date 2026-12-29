# Nothing is heard

**Alerts:** `AmeenNothingHeard`, `AmeenTelemetryLost`. **Customers notice:** perhaps nothing, perhaps everything stands still. While this is on, **no other alert can come.**

## Look

First: do the servers serve?

```
nodes
log '"event":"server.start'
```

Then: do they reach the collector?

```
log '"event":"telemetry.'
```

## Do

| What you see | What to do |
|---|---|
| The servers are not there | [Turns are failing](turns-failing.md) |
| `no_connection`, `timeout` | The collector, or the way to it. In a cluster the policy of the network must let the servers out to it: guide [Telemetry](../guides/telemetry.md) |
| `status_401`, `status_403` | The credential of the collector has changed |
| The servers say nothing of it | The way from the collector to Prometheus. Look at the log of the collector |
| `queue_full` | The collector is too slow, or was away for long. What was lost stays lost; customers were not held up |

## Over

The figures are there again. Look back at the time in between: the log of the servers has the lines `server.alert` of it.

```
SINCE=6h log '"event":"server.alert"'
```
