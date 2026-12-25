# 0048 — The runtime's public surface, and the additions outside it

Date: 2026-12-25. Work package: WP08. Changed after the review of WP08: `lookup`, a required `platformMode`, `timeZone`, `lookupMs`.

- `createAgentRuntime(options)` gives `run` and `stream` (the kernel's `TurnRunnerPort`), `trace`, `resume` and `switches`. It is given ports only: storage (kv, events, jobs), the ledger, the pack registry, the action gateway, and optionally a model, knowledge, consent and telemetry. It constructs no adapter.
- **`RuntimeOptions.platformMode` is required.** `createAgentRuntime` throws without it (0044).
- **`RuntimeOptions.timeZone(tenant)`** is new and optional: the tenant's time zone as an IANA name, for dates and times a customer gives (0041). Without it only a moment that states its own offset is taken.
- **`limits.lookupMs`** is new (24 hours): for how long after a turn began the gateway is trusted to still hold the record of its requests (0039). It must not be longer than the gateway's `requestRetentionMs`.
- **`stream`** yields a status, the whole checked text as one piece, the UI payloads and the end. Text is not streamed token by token, because it is checked before it is sent.
- **Tenant.** Called inside `withTenant`, the runtime uses that tenant; otherwise it loads one through `options.tenant`. Without either a turn is refused.
- **Kernel: `ActionGatewayPort.lookup`** is new, with the types `ActionLookupQuery` and `ActionLookup`. `lookup(scope, { idempotencyKey })` says what became of a request: `none`, `received`, `awaiting_confirmation`, `in_progress`, or `settled` with the outcome as it was first returned. It reads the request's record and does nothing else: it starts nothing, repeats nothing and writes no receipt. It is the smallest addition that lets an interrupted caller find out without sending a write a second time. The action gateway implements it in `requests.ts` (`lookupRequest`). Every implementation of the port must now have it.
- **Kernel: `TurnTracePort` and `TurnTrace`** are new. The evaluation runner is in the same layer as the runtime and may reach it only through kernel ports, and it must see where a message went. The trace holds routes, strategy, level, model calls and how the answer was checked, and no content.
- **Kernel type tests** cover `TurnTrace`, `TurnRouteTrace`, `TurnTracePort` and `ActionLookup`, so a change to any of them is a visible change of the contract.
- **Grounding exports.** `Evidence` gained the members `negatives`, `days`, `stems`, `tokens` and `counts`, beside `numbers`, `dates`, `times`, `words`, `digits` and `links`. `Ungrounded.kind` gained `word` and `identifier` (0042).
- **Pack format: `signal`** on agents and sub-agents is new and optional (0041). The bank pack sets three. The packs were signed again.
- **What the server wires (WP09)**: `tenant`, `customerName`, `platformMode`, `timeZone`, `requiredConsent`, a worker on the queue `runtime.resume` that calls `runtime.resume`, and the mapping of a channel's buttons to `ui_action` and `confirmation` inputs.
