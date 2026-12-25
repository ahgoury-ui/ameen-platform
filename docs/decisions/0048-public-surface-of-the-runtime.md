# 0048 — The runtime's public surface, and two additions outside it

Date: 2026-12-25. Work package: WP08.

- `createAgentRuntime(options)` gives `run` and `stream` (the kernel's `TurnRunnerPort`), `trace`, `resume` and `switches`. It is given ports only: storage (kv, events, jobs), the ledger, the pack registry, the action gateway, and optionally a model, knowledge, consent and telemetry. It constructs no adapter.
- **`stream`** yields a status, the whole checked text as one piece, the UI payloads and the end. Text is not streamed token by token, because it is checked before it is sent.
- **Tenant.** Called inside `withTenant`, the runtime uses that tenant; otherwise it loads one through `options.tenant`. Without either a turn is refused.
- **Kernel: `TurnTracePort` and `TurnTrace`** are new. The evaluation runner is in the same layer as the runtime and may reach it only through kernel ports, and it must see where a message went. The trace holds routes, strategy, level, model calls and how the answer was checked, and no content.
- **Pack format: `signal`** on agents and sub-agents is new and optional (0041). The bank pack sets three. The packs were signed again.
- **What the server wires (WP09)**: `tenant`, `customerName`, `platformMode`, `requiredConsent`, a worker on the queue `runtime.resume` that calls `runtime.resume`, and the mapping of a channel's buttons to `ui_action` and `confirmation` inputs.
