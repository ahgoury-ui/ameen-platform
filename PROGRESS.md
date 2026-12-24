# Progress

Status values: not started, in progress, done. Builders and reviewers follow Part 4 of `docs/plan/3-BUILD_PLAN.md`.

## Phase A — Foundation

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP00 | Repository bootstrap | Opus | Fable | done | 2026-12-23 |
| WP01 | Kernel | Fable | Opus | done | 2026-12-24 |
| WP02 | Store | Opus | Fable | done | 2026-12-24 |
| WP03 | Trust | Fable | Opus | done | 2026-12-24 |
| WP04 | Identity and policy | Fable | Opus | done | 2026-12-25 |
| WP05 | Model gateway | Opus | Fable | done | 2026-12-25 |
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
4. **Before production: one live exchange with each model provider family and each secret store you will use** (OpenAI-compatible, Azure, Anthropic, Google; Azure Key Vault, AWS Secrets Manager, Google Secret Manager, Vault). No fixture in WP05 was recorded from a real service; only plain non-streaming chat for OpenAI-compatible and Azure follows the old repository's working code. This needs accounts and keys, which only the owner has.

Done: container runtime installed (Podman, 2026-12-24); GitHub repository created and `main` pushed, verify workflow green (2026-12-23).

## Log

### WP05 — Model gateway — done 2026-12-25

- **Built:** `generate`, `stream` and `embed` over one path (request check, preparation, attempts, retries, fallback, deadline, output caps in tokens and bytes); provider mappings for OpenAI-compatible, Azure, Anthropic, Google and mock, through one injected fetcher; routing by task class, tier and provider with residency filter, allow-list and per-route capabilities; daily and monthly budgets in exact decimals with reservation and settlement by compare-and-set; usage ledger; per-tenant response cache on anonymised input; anonymisation (detection by form, by field name, by declared fields and by `personalValues`; reversible placeholders; streaming restore; a last check of the finished body); outbound guard; secret adapters for env, file, Azure Key Vault, AWS Secrets Manager (SigV4), Google Secret Manager and Vault; own check of structured output (no new dependency).
- **Kernel:** optional `personalValues` on model and embedding requests; optional `personalFields` and `plainFields` on `ModelToolDef`.
- **Decisions:** 0021 providers and structured output, 0022 routing, budgets, usage and cache, 0023 anonymisation (with the table of what is replaced where, and the gaps), 0024 outbound requests and secrets.
- **Review:** Fable, three rounds. Round 1: 3 blocking (one absurd usage figure from a provider locking a tenant's budget for good; numbers in space-separated groups leaving raw; common field names and JSON-text tool results not handled) and 11 smaller, all fixed. Round 2: 1 blocking (values learned from tool data rewriting the operator's instructions, which also let a customer's chosen name remove guardrail words) and 7 smaller, fixed: instructions are never rewritten by learned values. Round 3: 1 item (a card or phone number written as a JSON number with `.0` or an exponent leaving raw), fixed and confirmed: "fit to merge".
- **Verify at `93f85dc`:** lead, offline: 1184 tests, 1178 pass, 6 PostgreSQL skips, 0 mutant survivors. Store unchanged, so no local PostgreSQL run. GitHub `verify` on `main` (merge `301e9a9`): success, 1374 pass, 0 skipped, 158 mutant runs, 0 survivors.
- **Not verified:** nothing was exchanged with a real provider or secret store (owner action 4). Per-family limits in decision 0021 (temperature, stop texts, output with tools) come from documentation knowledge.
- **Known limits (decision 0023 lists them exactly):** "no raw personal data" holds for the listed kinds and forms only; names in free text are found only through `personalValues` or declared or narrow person fields; a name in a generic field (`name`, `recipient`, `city`) is replaced where it stands but not looked for elsewhere, so a third party's name repeated in a later message leaves raw; lists of short digit groups (`sizes 38 40 42 44 46`) are masked like a phone number; about 6 to 9 percent of some ordinary digit runs of card length pass the card check by chance and reach the model as a placeholder; a few number spellings are missed (`612 - 345 - 678` without a label, `1.4111111111111111`); a whole `personalValues` entry equal to text in the instructions is replaced there. Also: tenant settings only narrow the operator's routes, budgets, caps and cache; a region is what configuration says; a dead process leaves its budget reservation until the period ends; the outbound guard checks host names, not resolved addresses; `ModelPort` cannot carry provider thinking blocks; some cloud sign-ins are not supported (AWS IRSA, Azure App Service identity, Google key files, Vault KV v1).
- **Acceptance items handed forward:** WP06: tool-call arguments are checked against the tool's schema; a hostile model placing a real value in another argument is the action gateway's concern; a stricter outbound guard for connectors. WP07: packs name person fields `fullName`/`firstName` or declare `personalFields`, declare catalogue `name` fields plain, and the bank pack declares its two field words that rule 7 keeps out of the engine. WP08: pass the verified customer's full name as one value in `personalValues` on every call, never free-form profile text, leave out a name under 3 characters, and write the whole name into the system text. WP09: load the routing file from `PlatformConfig`. WP10: whether changing budgets or routes needs a second person. WP11: tools that return JSON as text.

### WP04 — Identity and policy — done 2026-12-25

- **Built (identity):** tenant resolution by API key, token or host with no fall-through and no default tenant; API keys from 32 random bytes, stored hashed and bound to tenant and key id, constant-time compare, expiry, rotation, cascading revocation; token verification with a per-issuer allow-list (RS256, PS256, ES256, EdDSA), `kid` required, key-carrying headers refused, issuer, audience and time checks, bounded key cache behind an injected fetcher; fixed permissions and roles, deny by default, platform roles separate; agent identity with scopes; token exchange port (refuses when unconfigured); refusal records written after the answer through a bounded recorder.
- **Built (policy):** JSON rule sets with 14 fixed operators over a fixed field table, strict validation at store and load, three-valued evaluation (what cannot be evaluated never allows), precedence deny > escalate > step_up > confirm > allow, exact decimals, evaluation bounds; ceilings and velocity limits by compare-and-set; immutable versioned rule sets with `policyVersion = <version>@sha-256:<digest>`; maker–checker approvals and break-glass, ledger entry before each step.
- **Kernel:** `PolicyRequest.requestId`, and `Principal.responsible` (the person behind a credential, set by identity only).
- **Decisions:** 0015 tenant resolution and API keys, 0016 token verification, 0017 roles, agents and token exchange (with a table of all administrative calls), 0018 rule language, 0019 limits, 0020 approvals and break-glass.
- **Review:** Opus, three rounds. Round 1: 3 blocking (self-approval through an issued API key; role limits bypassed by issuing a key; wrong-typed facts ending in allow) and 12 smaller, all fixed. Round 2: 1 blocking (the `security` role reaching `tenant_admin` through the issuer role map or a service subject) and 6 smaller, fixed. Round 3: 1 item (a late identical put undoing the operator's issuer change), fixed and confirmed: "fit to merge". Every hostile token the reviewer built was refused in round 1.
- **Verify at `4c07227`:** lead, offline: 1005 tests, 999 pass, 6 PostgreSQL skips, 0 mutant survivors. Store and trust unchanged, so no local PostgreSQL run. GitHub `verify` on `main` (merge `acaccd3`): success, 1195 pass, 0 skipped, 158 mutant runs, 0 survivors.
- **Changed behaviour to know:** a tenant can change nothing on its own token issuer; the platform operator does it until WP10 puts issuer configuration under maker–checker. Bootstrapping a tenant needs a platform-issuer token that names the tenant.
- **Known limits (in the decisions and guides):** two issuers of one kind are still possible when an operator adds two at the same moment, and a failed check after an issuer write can report failure for an issuer that is live (decision 0015 says "one issuer per kind"; correct with the fix in WP10); a key issued by a key of a personless service is not stopped by disabling the service (WP10); for a leaked key revoke, do not rotate; one refusal line for all tenants, so one tenant's stuck ledger delays the others' refusal records (WP09); no rate limiting of failed sign-ins (WP09); a per-tenant velocity limit refuses many of a burst of simultaneous requests as unavailable (28 of 60 measured); the directory `unbind` takes no owner (next store port change); one person with two subject ids at the identity provider cannot be detected.
- **Acceptance items handed forward:** WP06: unique request ids and no repeat execution; confirmation counted under the request's session; the exchange adapter takes token-service addresses from operator or approval-bound configuration through the outbound guard; the gateway copies `decision.policyVersion` into receipts. WP09: wrap the key fetcher with the outbound guard; authorise reads of keys, issuers, hosts and role assignments; expose `droppedRecords` and `failedRecords`. WP10: issuer configuration as an approval kind, proof of ownership for hosts and issuers, review queue for break-glass uses.

### WP03 — Trust — done 2026-12-24

- **Built:** per-tenant hash-chained ledger on one event stream, with the hash algorithm recorded per record; signed checkpoints (every 100 records by default, on every export and purge) carrying algorithm tag and key id; receipts as the kernel `Receipt` union, signed, idempotent by id, with an index; one verifier for the stored ledger and for exports; JSON-lines export with a signed header; purge with a signed statement and anchor; consent versions and records with a fail-closed `require`; retention schedules and a purge job; data-subject requests with a 30-day clock on injected time; `tools/verify-ledger.mjs` (`npm run verify:ledger`), offline, keys given out of band. Kernel: `JobQueue.purge` added and implemented in the store (settles the WP02 gap).
- **Decisions:** 0010 ledger chain, 0011 checkpoints, export and verifier, 0012 purge, erasure and job retention, 0013 consent and the request clock, 0014 damage stays visible.
- **Review:** Opus, three rounds. Round 1: 7 blocking (truncation, rewrite and damage hidden by the platform's own next write or purge; false alarms; raw arguments accepted in receipts; nine checks without a test) and 12 smaller, all fixed. Round 2: 2 blocking (damage reporter hanging the platform ledger; receipts refused for the form of a text) and 7 smaller, fixed. Round 3: 1 item (the damage report did not reach the platform ledger from inside a tenant's flow), fixed and confirmed: "fit to merge".
- **Verify at `6ced008`:** lead, offline: 628 tests, 622 pass, 6 PostgreSQL skips, 110 mutant runs, 0 survivors. Lead, PostgreSQL at `6083847` (store unchanged since): 757 pass, 121 mutants, 158 runs, 0 survivors. GitHub `verify` on `main` (merge `adf21e2`): success, 818 pass, 0 skipped, 158 mutant runs, 0 survivors.
- **Known limits (in the decisions and `docs/guides/trust.md`):** no operator recovery step after real damage, so every append for that tenant is refused until one exists (assigned to WP10); an attacker who can also delete the witness is caught only by an anchor outside the database; up to 1000 unsigned records after the last checkpoint are at most a notice; no key revocation or validity period; a node can fail to append or export for one tenant while other nodes write to it without pause, above roughly 100 appends per second (turn-taking assigned to WP09); narrow receipt-id takeover race (R4); consent status shown wrong after overlapping activations (R5); a late failing fulfilment can remove another call's claim (F1) and the ledger can hold two outcomes for one request (F2), to fix when requests are next touched; the store has no platform event log yet.
- **For WP09 (acceptance):** create the ledger outside any tenant flow, wire `onIntegrityFailure` to the platform ledger, alert on `unreportedRefusals()`, wire `createTrust` into the server.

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
