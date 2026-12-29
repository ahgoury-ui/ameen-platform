# Observability: objectives, alerts, dashboards

What the platform sends is in the guide [Telemetry](telemetry.md). Here is what is made of it, as files for Prometheus and Grafana. Decision [0111](../decisions/0111-objectives-alerts-and-figures.md) says why they are as they are. What to do when an alert comes: [Runbooks](../runbooks/README.md).

| File | |
|---|---|
| `deploy/observability/prometheus/ameen.rules.yaml` | objectives, the figures they are measured by, and the alerts |
| `deploy/observability/grafana/ameen-service.json` | how turns end, how long they take, what the systems of tenants answer |
| `deploy/observability/grafana/ameen-models.json` | calls to models, tokens, cost |
| `deploy/observability/grafana/ameen-security.json` | records that failed, attacks blocked, security events that do not arrive |

## Set it up

1. Let the servers send to a collector ([Telemetry](telemetry.md#switch-it-on)), and the collector pass the metrics on to Prometheus over OTLP. Prometheus needs `--web.enable-otlp-receiver`; its address is then `/api/v1/otlp`. Keep `translation_strategy` at its default: the rules use the names it gives.
2. Give Prometheus the file of the rules under `rule_files`, and let its Alertmanager tell people. `severity` is `page` (now) or `ticket` (the next working day). `runbook` is a path in this repository: put the address of your copy before it.
3. Import the dashboards into Grafana, with this Prometheus as the data source. Set its "Scrape interval" to `30s`: that is how often the servers send. At the top of each one choose the service and the tenants.

A deployment has the name of `TELEMETRY_SERVICE_NAME` as `job`. Alerts keep `job` and the tenant apart, so two deployments may share one Prometheus. When one of them falls silent, `AmeenNothingHeard` names it for six hours; the same happens after you have taken one away for good.

## Objectives

| Objective | |
|---|---|
| `turns_not_failed` | 99.5 % of the turns that ended did not fail, over 30 days |
| `turns_in_time` | 95 % of the turns that did not fail took 12.8 seconds at most, over 30 days |

They are proposals, for each tenant alike. Change the number at the top of the rules, and the alerts follow; the text on the dashboard you change yourself. The time can only be one of the bounds the platform counts by: 6.4, 12.8 or 25.6 seconds.

An alert on an objective comes when the errors that a month allows are being used up too fast: in two days (`page`) or in five (`ticket`). It needs at least 10 or 20 turns in its time, so that one failure at night wakes nobody. With less traffic than that an objective says little; look at the dashboard.

## Try it

```
npm run test:observability
```

With podman or docker. Prometheus' own test program gives every alert a day on which it must fire and one on which it must not. Then a real Prometheus takes the figures of a real server; the names it gives them are compared with those that the rules are checked by, and every query of the dashboards is asked. A real Grafana takes the dashboards. `KEEP_OPEN_MS=600000` leaves both open for ten minutes to look at. `npm test` checks without containers that every metric, label and value in the files is one the platform sends.

## Known limits

- **A failure is counted for each try.** A job of a queue that fails three times is three failed turns.
- **The very first of its kind can be missed.** A series that begins with 1 has not risen for Prometheus. Incidents are told from the start with 0, so none of those is missed, except in the first half minute of a process, before it has sent anything. A first failure of a tenant is, and the second counts.
- **After a restart of a node** what it had counted begins anew. Prometheus knows that. What was not sent before the end is lost.
- One node of several that says nothing has no alert here: watch the pods or machines with the tools of your cluster.
- Memory, processor and the database are not here either.
- The figures of cost are those of the operator's prices. The [console](control-plane.md) shows a tenant its own, from the records and not from here.
- Tried with Prometheus 3.17.0 and Grafana 13.4.1, and with no service of a cloud.
