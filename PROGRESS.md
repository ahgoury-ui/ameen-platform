# Progress

Status values: not started, in progress, done. Builders and reviewers follow Part 4 of `docs/plan/3-BUILD_PLAN.md`.

## Phase A — Foundation

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP00 | Repository bootstrap | Opus | Fable | done | 2026-12-23 |
| WP01 | Kernel | Fable | Opus | done | 2026-12-24 |
| WP02 | Store | Opus | Fable | done | 2026-12-24 |
| WP03 | Trust | Fable | Opus | not started | |
| WP04 | Identity and policy | Fable | Opus | not started | |
| WP05 | Model gateway | Opus | Fable | not started | |
| WP06 | Action gateway | Fable | Opus | not started | |
| WP07 | Packs | Opus | Fable | not started | |
| WP08 | Agent runtime | Fable | Opus | not started | |
| WP09 | Server, web channel, widget | Opus | Fable | not started | |

**Milestone A:** clean platform at v4 parity, isolation and zero-downtime proven. Not reached.

## Phase B — Pilot-ready

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP10 | Control plane and console | Opus | Fable | not started | |
| WP11 | Connect your own systems | Opus | Fable | not started | |
| WP12 | Knowledge | Opus | Fable | not started | |
| WP13 | Evaluations and model upgrade pipeline | Opus | Fable | not started | |
| WP14 | Deploy anywhere | Opus | Fable | not started | |
| WP15 | Observability, operations and audit evidence | Opus | Fable | not started | |
| WP16 | Security hardening | Fable | Opus | not started | |

**Milestone B:** ready for a supervised pilot with a real customer. Not reached.

## Phase C — Product

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP17 | Rules, workflows, human handoff | Opus | Fable | not started | |
| WP18 | WhatsApp and voice | Opus | Fable | not started | |
| WP19 | Product surface | Opus | Fable | not started | |
| WP20 | Fourth industry: clinic pack | Opus | Fable | not started | |

## Phase D — Frontier (built when a customer asks)

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP21 | Outbound outreach | Fable designs, Opus builds | Fable | not started | |
| WP22 | Customers' own AI agents | Fable designs, Opus builds | Fable | not started | |
| WP23 | Enterprise options | Fable designs, Opus builds | Fable | not started | |

## Owner actions

1. **Free more space on drive C:.** About 2 GB free on 2026-12-24 (it was 0 on 2026-12-23). Builds run with `TEMP`, `TMP` and `npm_config_cache` on D: (`D:\ameen-wp00-tmp`); a plain `npm run verify` uses the OS temp directory on C:.
2. **After a reboot, start the container machine:** `podman machine start`. Podman 5.8.10 (portable release) is in `D:\Podman`, on the user PATH, with `XDG_DATA_HOME=D:\Podman\data` so the machine image stays on D:.
3. **Delete `D:\ameen-wp00-tmp`** when no build session is running (npm cache, temp files and review fixtures; nothing depends on it).

Done: container runtime installed (Podman, 2026-12-24); GitHub repository created and `main` pushed, verify workflow green (2026-12-23).

## Log

### WP02 — Store — done 2026-12-24

- **Built:** `MemoryStore`, `SqliteStore` (built-in `node:sqlite`), `PostgresStore` (forced row-level security plus explicit tenant filters, non-owner application role); migrations with checksums, lock and an expand/contract checker; job leases with `SKIP LOCKED`; payload-free `LISTEN/NOTIFY` with a snapshot cursor and polling fallback; pgvector preselect with exact re-ranking; conformance suite exported from the package; mutation stage in verify (118 tenant-filter mutants); `npm run test:postgres` (podman or docker); CI service container.
- **Added in review:** per-tenant share of the waiting room with round-robin turns; change looks read bounded pages (ordered index scan forced inside `changed_streams`) and resync instead of replaying after an unusable cursor; the queue gives way for a full event-loop round, also between the statements of one SQLite transaction; connect timeouts are reported as unavailable; the mutation tool names survivors and treats a run that could not reach the database as undecided (repeated, never a kill).
- **Decisions:** 0006 store structure and tenant barriers, 0007 SQLite driver, 0008 PostgreSQL roles, leasing and change feed, 0009 behaviour the port leaves open.
- **Review:** Fable, five rounds (the fourth and fifth approved by the owner with `continue`). Tenant isolation held in every round. Round 1: 14 defects; round 2: 6; round 3: 6 (R1 to R6); round 4: one flaky new test and four low items; round 5: all confirmed fixed, "fit to merge", no blocking item. Tests that changed were checked by the reviewer against hand-made faults and found not loosened.
- **Verify at `63b28c5`:** lead, offline: 503 tests, 497 pass, 6 PostgreSQL skips, 107 mutant runs, 0 survivors. Lead, PostgreSQL in a podman container: 689 pass, 0 skipped, 118 mutants, 154 runs, 0 survivors. GitHub `verify` on `main` (merge `c3734e4`, Linux, pgvector service container): success in 1 m 46 s, 689 pass, 0 skipped, 154 mutant runs, 0 survivors.
- **Known limits:** four tenants flooding at once can refuse everyone, the platform's own looks included (per-tenant rate limits belong to WP09); a watcher that knows only the kernel port cannot receive the resync signal (add `onResync` to the kernel port when a consumer needs it); after a failover that loses committed events a subscriber hears nothing until the stream passes its old position; the bounded page of `changed_streams` was measured on PostgreSQL 17 only, and `lease_jobs` was not examined for the same planner weakness; in `tools/lib/mutant-outcome.mjs` a case failing for an environmental reason outside the two lists (for example "too many clients") still counts as a kill; migration `0001_initial.sql` was amended in place during review, so development databases made before `63b28c5` must be recreated.
- **This machine:** drive D: is a slow mechanical disk. The same verify takes about 9 minutes here and under 2 on GitHub, and PostgreSQL tests with time limits have failed here under load. A red local run whose cause is the disk or the container is recorded, not chased; the GitHub run decides.
- **Kernel gaps noted for later packages:** purge of finished jobs (settle in WP03); enumeration and a platform-level tenant erase (before WP10 and WP16); job failure text not readable; no "too large" error code; callers of `events.read` must always pass `limit`; no resync signal on the kernel `watch`.

### WP01 — Kernel — done 2026-12-24

- **Built:** contracts (`Tenant`, turn request/response, `ActionDef`, `ActionBinding`, `PolicyDecision`, `Receipt`, `UiPayload`), 24 stable error codes, tenant scope and async-local tenant context, ports, crypto registry, strict config schema. No runtime dependencies. Guide: `docs/guides/kernel.md`.
- **Ports beyond the plan list** (required by decision 0001): `PlatformStoragePort`, `AuditLedgerPort`, `ConsentPort`, `PackRegistryPort`, `KnowledgePort`, `TurnRunnerPort`, `ActionGatewayPort`.
- **Crypto:** SHA-2/SHA-3, HMAC, HKDF, Ed25519, ML-DSA-65, AES-256-GCM, ChaCha20-Poly1305, ML-KEM-768, composite signatures; verify-only RS256, PS256, ES256 with JWK import for OIDC. Node 24.11 with OpenSSL 3.5.4 supports both post-quantum algorithms (checked with real calls).
- **Decisions:** 0004 kernel contracts and scopes (scopes are unforgeable capability objects; one flow, one tenant; separate narrow platform surface; hand-written config validator instead of `ajv`), 0005 crypto registry (stored form, rotation, post-quantum detection, no classical KEM, composite construction).
- **Review:** Opus, three rounds. Round 1: 14 defects and 5 contract gaps (shared key id broke composite verification; post-quantum tests vacuous; captured scopes crossed tenant flows; async iterables lost tenant context; credentials in endpoint URLs; no OIDC algorithms; no run-as-customer path; receipts could not record early refusals). Round 2: 6 more (confirmation without principal; provider key ids rejected; oversized RSA modulus stalled the process; weak RSA exponent accepted; receipt shapes). Round 3: all confirmed fixed; one doc-comment contradiction fixed before merge. No open defects.
- **Verify:** green, 273 of 273 tests, 0 vulnerabilities.
- **Carried forward:** every port method returning an `AsyncIterable` must return one bound with `bindTenantIterable` (conformance suites test it). A stored principal loses its token, so resumed turns and workflow steps refuse run-as-caller bindings with `credential_missing`. Signing is synchronous with in-process keys; a key-service signer needs an async port (WP16). `PolicyPort` rejects with `unavailable` when rules cannot load and the gateway records a `precondition` refusal (WP04, WP06). Config fields `trust.signingKeyRef`, `packs.directory`, `telemetry.exporter`, `limits.*` are provisional until their packages are built.

### WP00 — Repository bootstrap — done 2026-12-23

- **Built:** npm workspaces with 14 empty packages (`@ameen/*`), strict TypeScript with project references, `node:test` through `tsx`, placeholder apps, packs and deploy folders, `AGENTS.md`, GitHub Actions workflow. `npm run verify` runs seven stages: typecheck, boundaries, size, tests, banned words, pack evaluations, dependency audit.
- **Tools:** `tools/check-boundaries.mjs`, `tools/check-banned-words.mjs`, `tools/check-size.mjs`, `tools/run-tests.mjs`, `tools/run-pack-evals.mjs`, `tools/run-audit.mjs`, `tools/verify.mjs`.
- **Decisions:** 0001 dependency table (downward only; single deviation: `server` may import `channels` and `control-plane`; global Web Crypto allowed only in `apps/`), 0002 banned-word list, 0003 toolchain (TypeScript pinned to 6.0.3; audit reports "skipped: offline" locally and must be online in CI).
- **Review:** Fable, three rounds. Round 1: same-layer imports allowed, global Web Crypto bypass, loader aliases unseen, banned-word check scanning ignored files and false positives. Round 2: crypto rule wrongly applied to browser apps. Round 3: all confirmed fixed, no open defects.
- **Verify:** green, 173 of 173 tests, 0 vulnerabilities.
- **Carried forward:** same-layer packages reach each other only through kernel ports, so WP01 must define ports for the audit ledger and for running a turn; L2 packages test against a `StoragePort` fake, not the `store` package. `tools/run-pack-evals.mjs` fails once a pack has an evaluation set and no runner (expected from WP07). "Only `server` constructs adapters" is checked by class-name convention only.
