# 0110 — Traces, metrics and logs over OTLP

Date: 2026-12-28. Work package: WP15, part A. How to use it: the guide [Telemetry](../guides/telemetry.md).

**Decision.** The port of the kernel gets one adapter, written by us, that sends OTLP over HTTP as JSON. No SDK: the dependency table has none, and what is needed of it is small.

**What was looked up on 2026-12-28.** Semantic conventions for generative AI v0.1.0 (2026-11-21, status Development), in a repository of their own since they left the general ones, on top of semantic conventions v1.45.0; OTLP 1.12.0; the specification of OpenTelemetry v1.55.0. The release of v0.1.0 gives no address of a schema, so none is sent.

**Where it lives.** The names are pure data and are in the kernel (`telemetry/vocabulary.ts`), because four layers write them and checks of dashboards read them. The adapter is in `server/src/telemetry`, the only place that makes adapters. No new package and no new edge in the table of 0001.

**Names**
- A turn is `invoke_workflow`: the platform decides the order of the steps, so it is no agent in the words of the conventions.
- One route tried is one `chat` span, its repeated attempts included, as the conventions ask. A route that a budget refused was never called and has none; an answer from the cache has none and is counted in `ameen.model.calls`.
- Tokens are counted only when the provider gave them. Estimates have a metric of their own, so nobody adds the two by mistake.
- The conventions have no word for a tenant: `ameen.tenant.id`. `gen_ai.conversation.id` is left out, because a channel may make the id of a session out of a telephone number.
- `gen_ai.response.finish_reasons` is not sent; no provider's words for it are among the forms.

**No content, by construction**
- A closed list of names. Each has a form (a word, a number, one of a few values), and a value without it is dropped and counted. A sentence has no form.
- The detector of personal data looks at every free word as a second line. A model name may end in a date, so for names of models alone numbers are let through.
- Metrics take only the labels in their table; none is a turn, a conversation or a customer. After 5000 series the rest is one, without a tenant.
- A test has conversations with a made-up customer's data, in English and Arabic, and looks through all three signals and the log with the detector and for each value itself. It was seen to fail with a planted leak in the log and one on a span.
- Left: the id of a tenant is the operator's choice and is sent as it is.

**Whose it is.** The active span and the tenant go with the flow of the program (`AsyncLocalStorage`), so tenants at the same time do not mix. Work for another tenant begins a trace of its own. A `traceparent` from outside is not believed: a stranger could otherwise join or name the traces of others. None is sent to models and systems either.

**A turn never waits**
- Bounded boxes (4096 spans, 4096 log records; 256 in a request), sent every 5 seconds, metrics every 30. A request ends after 10 seconds, an answer is read up to 64 KiB, and redirects are not followed, because the credential would go along.
- Repeated: 408, 429, 502, 503, 504 and a lost connection, five times for each batch with pauses from 1 to 30 seconds. Everything else is a loss, and so is what the collector refuses of a request. Losses are counted in `ameen.telemetry.lost` and said in the log.
- An answer of 200 that is no JSON object is no collector but a web page, and counts as a loss.
- The last flush runs beside the closing of the store, for 3 seconds at most, and half a second more for the last line. Both fit into the time that every recipe gives after `SHUTDOWN_GRACE_MS`.
- That the exporter fails is said on stderr alone, or it would feed itself.

**The credential** is a reference and is read at the start, so a wrong one is found out by the operator and not weeks later. It is read anew after a 401 or 403. Production refuses to send it over http, except to the same machine. Without one, http is allowed: a collector in the same cluster is the usual case.

**The recipes**
- *Chart:* `telemetry.endpoint` alone decides whether anything is sent. The policy for the network exists only with an endpoint and `network.collector.to`, for the pods that serve and work and not for migration and backup. An endpoint that no rule leads to is refused at rendering, and so is a rule without an endpoint. The port is said beside the peers, because a policy sees the port of the pod and not that of the Service.
- *Compose:* two more files, because Compose has no secret that may be missing, and an empty endpoint is a wrong one.
- *Modules for clouds:* the settings are among those `environment` takes. `TELEMETRY_HEADERS_REF` must have a place in `more_secrets`; a credential that is written there in place of a reference is refused, and the refusal does not repeat it. AWS lets a server out to port 443 alone, so another port is refused.

**Proven against something that is not ours.** `npm run test:telemetry` starts the official Collector 0.167.0, by its digest, has real turns, and compares each record it wrote down with what was sent. It was seen to fail with a wrong name of a field and with a time written as a number. It is a job in GitHub, and needs no account.

**Not done, and left.** Versions of our packages are all 0.0.0, so `service.version` is not said. The usage records of the model gateway have no channel; the metrics do. Metrics of the process and of the database.
