# Telemetry: traces, metrics and logs

The server can send what it says about itself to a collector of yours, over OTLP (HTTP, JSON). Decision [0110](../decisions/0110-telemetry.md) says why it is as it is. By default nothing is sent.

## Switch it on

| Variable | |
|---|---|
| `TELEMETRY_EXPORTER` | `none` (the default), `otlp`, or `console`: spans and metrics as JSON lines on stdout, to look at while developing |
| `TELEMETRY_ENDPOINT` | the collector, such as `https://collector.example:4318`, without `/v1/…`. A setting of the operator; no tenant has one |
| `TELEMETRY_HEADERS_REF` | a reference to the credential, where the collector asks for one. The secret is `name=value`, more of them with commas between, and signs that are not plain as `%20`. In production it goes over https alone |
| `TELEMETRY_SAMPLE_RATIO` | the share of turns whose trace is sent, `1` by default. Metrics and logs are always whole |
| `TELEMETRY_SERVICE_NAME` | `ameen` by default; tell two deployments apart by it |

A setting that contradicts another stops the start, and so does a credential that cannot be read. A changed credential is read again when the collector refuses the old one.

| Where | How |
|---|---|
| Kubernetes, OpenShift | `telemetry.endpoint`, `telemetry.headers` (an existing Secret) and `telemetry.sampleRatio` in the values. A collector in the cluster also needs `network.collector.to`, and `network.collector.port` for the port of **its pods**; without an endpoint no way to one is open. A name such as `collector.monitoring.svc` or a private address is in the cluster also with https |
| Compose | `COMPOSE_FILE=compose.yaml:compose.collector.yaml` and `TELEMETRY_ENDPOINT` in `.env`; with a credential in `secrets/collector-headers` (`chmod 0444`) also `:compose.collector-headers.yaml` |
| systemd | the lines at the end of `ameen.env.example`; the credential is `/etc/ameen/secrets/collector-headers`. A machine from before this needs `install.sh` of a new release once |
| Google, AWS, Azure | `environment` of the module, with `TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS"` and `collector-headers` in `more_secrets`: on a deployment that runs, in [this order](clouds.md#a-secret-for-a-deployment-that-runs). On AWS a server is let out to port 443 alone |

## What is sent

Every span, series and log record names its tenant (`ameen.tenant.id`; `ameen-platform` is the platform itself). **Content is never sent**: no message, answer, name of a customer, value of a field or address. A name that is not in `packages/kernel/src/telemetry/vocabulary.ts` cannot be written, and a value that has not the form of its name is left out. The ids of tenants are sent, so give no tenant an id that is somebody's name or number. An action that a tenant made itself (`custom.…`) is sent as `custom` and never by its name, which somebody there chose; which one it was is in the audit records.

**Spans.** One tree for each turn. The names and those of `gen_ai.…` attributes are from OpenTelemetry's conventions for generative AI, v0.1.0, which are still in development.

| Span | |
|---|---|
| `invoke_workflow` | the turn. Its id is `ameen.turn.id`, which is also in the audit records |
| `chat <model>`, `embeddings <model>` | one route of the model gateway, repeated attempts included |
| `ameen.action <tool>` | a request to the action gateway; below it `ameen.policy`, and `execute_tool <tool>` where a system was asked |
| `retrieval` | a search in the knowledge of the tenant |
| `ameen.check input`, `ameen.check answer` | the checks of the message and of the answer |

**Metrics.** Sums count from the start of a node. No series has a turn, a conversation or a customer in it. One metric has at most 500 series for each tenant, and 5000 in all; what is over counts in one for its tenant with `otel.metric.overflow`, and from the thousandth such tenant in one without a tenant.

| Metric | |
|---|---|
| `gen_ai.invoke_agent.duration` | time of a turn; with `error.type` when it failed. A message that is delivered again adds nothing here and nothing to `ameen.turns`, so one failure is one error. Where a turn first ends an earlier one whose node stopped, its time has that in it, as the customer waited for both; the earlier one has its own beside it |
| `gen_ai.client.inference.duration`, `gen_ai.client.embeddings.duration`, `gen_ai.execute_tool.duration`, `gen_ai.retrieval.duration` | time of a model, a system, a search |
| `gen_ai.client.inference.usage.input_tokens`, `gen_ai.client.inference.usage.output_tokens`, `gen_ai.client.inference.usage.cache_read.input_tokens`, `gen_ai.client.embeddings.operation.input_tokens` | tokens as the provider counted them |
| `ameen.model.estimated_tokens` | the most that calls can have used whose provider gave no count |
| `ameen.model.cost` | cost, by `ameen.model.currency` |
| `ameen.model.calls` | calls by route; `ameen.model.fallback` is true when another route had failed before |
| `ameen.turns` | turns by `ameen.channel` and `ameen.turn.status` |
| `ameen.checks` | checks passed and rejected, with the reason |
| `ameen.action.requests` | actions by tool and `ameen.action.outcome` |
| `http.server.request.duration` | requests to the API |
| `ameen.incidents` | what is behind `server.alert` ([server](server.md#watching)); from the start with 0 |
| `ameen.actions.unfinished` | writes whose outcome nobody knows, for each tenant. Every node with a worker says the same number: take the greatest, not the sum. 0 for a tenant that is suspended or deleted, where nobody looks: that is no word on what is left there |
| `ameen.security_export.failing` | seconds since the SIEM of a tenant last took its security events, while it does not. Each node with a worker reports the tenants it tried: take the greatest, not the sum |
| `ameen.telemetry.lost` | records that did not reach the collector, under the tenant they were of: `queue_full`, `unsent`, `refused`. Where a collector refuses a part of a request with several tenants, it does not say whose, and that part is under `ameen-platform` |

**Logs** are the lines of stderr, which stay there as well. Lines from before the server is there are on stderr only.

## When the collector is away

A turn never waits for it. Up to 4096 spans and as many log records wait in memory, a request may take ten seconds, and it is tried again with growing pauses up to thirty seconds. What finds no room is dropped and counted. The log says `telemetry.export.failing` with a reason, then `telemetry.export.restored`; at the stop, which gives it three seconds, `telemetry.unsent` with how much was left. A collector that answers with `Retry-After` in seconds is left alone for that long, for five minutes at most; what finds no room meanwhile is lost. A server that is killed loses what it had not sent.

## Look at it

```
npm run test:telemetry
```

starts the Collector of OpenTelemetry (a pinned image, with podman or docker), lets demo tenants have conversations, and compares what the Collector understood with what was sent, record by record.

Objectives, alerts and dashboards made of this: guide [Observability](observability.md).

## Known limits

- An https collector must have a certificate that Node knows, or one of your authority (`NODE_EXTRA_CA_CERTS`; `authority` in the chart). Client certificates are not offered.
- A trace that a caller sends along (`traceparent`) is not continued, and none is handed to models or systems.
- Nothing is said of the machine: memory, processor and the database are for the tools of your cluster or cloud.
- A turn that failed at its last write and is ended by another node can count twice.
- The boxes for what waits are for all tenants together: one that fills them makes others lose records too. The loss is counted for whoever had it.
- Tried with the Collector of OpenTelemetry 0.167.0, and with no vendor's own receiver.
