# 0070 — The sandbox

Date: 2026-12-26. Work package: WP11.

**Context.** A person has to see the conversation before asking for approval. A switch such as "test mode" inside the live path would have to be respected in every place that writes, counts or sends.

**Decision.** The sandbox is a separate platform in memory, made for one request and thrown away after it. It uses the real packs code, gateway, policy and runtime, with a memory store, a signing key of its own, and adapters that answer with made-up values.

- **There is no way out.** It is not given the outbound guard, the secrets, a model, or the store of the deployment. No live data, counter, ledger or system can be touched because none is there. The hooks of the pack do run in it. They are reviewed code of the build, may import nothing but the kernel, the pack library and their own files, and are handed no way to the network or a store.
- **What is tried is what is approved**: the same function makes the configuration for the sandbox and for the change.
- **Nothing is kept.** The console sends the whole conversation each time, at most 20 turns, and it is played again from the start.
- **It has a limit**: 30 trials a minute for a tenant, over all its staff and all nodes, previews included. A conversation is a platform of its own that is played from the start, and costs up to about half a second of a processor. As many as staff may send requests would slow the chats of all tenants.
- **It is marked** in the answer (`sandbox: true`) and on the screen, and it needs `config.propose`.
- It shows what would have been sent to the system.

**Consequences.** Answers are made up from the names and types in the description. How the real system words things is seen only in the preview of a real read. A write is never tried on a real system before it is in force, not even on a test system. The sandbox routes by rules; how a model would word or route is not shown. Limits per customer over days do not show either, since each run starts empty.
