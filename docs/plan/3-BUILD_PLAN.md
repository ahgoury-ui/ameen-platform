# Ameen Platform — Build Plan

Date: 2026-12-23. For the coding agent that executes the build. [2-ARCHITECTURE.md](2-ARCHITECTURE.md) is binding; [1-STRATEGY.md](1-STRATEGY.md) explains why.

---

## Part 1 — For the owner: what you do

1. Open the empty `ameen-platform` folder in Cursor and start Claude Code there with **Fable** selected. Allow it to edit files and run commands in that folder without asking each time.
2. Paste the **autopilot prompt** below once.
3. When it stops, read the short report. If it stopped at a milestone, try the product as the report describes. If it lists owner actions, do them. Then type `continue`.

That is all. The session builds, has a different model review each work package, fixes what the review finds, merges, and moves to the next one by itself. `PROGRESS.md` holds the state, so if a session ends for any reason (usage limit, closed window), open a new one and paste the same prompt; it resumes where it left off.

Grok and Composer are not required. If you want an outside opinion, run the **review prompt** in Grok at Milestone A and Milestone B.

### Autopilot prompt

```
You are the lead engineer building the Ameen Platform in this folder, working without supervision.

Setup: if docs/plan/ does not exist, copy the three files from
d:\MyShared\workspace\github-copilot-apps\cs-sharia-advisor\docs\plans\ameen-platform\ into docs/plan/ and run `git init`.
Read docs/plan/2-ARCHITECTURE.md and docs/plan/3-BUILD_PLAN.md in full, then PROGRESS.md if it exists.

Then repeat this loop until a stop condition:
1. Take the first work package in PROGRESS.md not marked done. Create branch wp-NN-short-name.
2. Build it following Part 2 rules, tests first. Use the builder named for it in Part 4. Delegate to a subagent of that model (Agent tool, `model` parameter) with a brief that names the work package, the files to read and the acceptance items, and check its work when it returns. Build it yourself only when you are already that model. Work packages that Part 4 gives to Fable are always built by a Fable subagent or Fable itself, never by a smaller model.
3. Run `npm run verify`. Fix until green without weakening any check.
4. Start a fresh review subagent on a different model from the builder. Give it the branch diff, the work package text and the architecture document, not your own opinion of the work. Ask for real defects only, each with file, line and a failing scenario.
5. Fix every confirmed defect, re-run verify, and have the reviewer confirm the fixes. At most three rounds; if defects remain, record them in PROGRESS.md and stop.
6. Merge the branch into main, update PROGRESS.md (status, date, what was built, decisions taken, verify summary), commit, and go to step 1.

Decisions the plan does not cover: choose what best fits the Principles in the architecture document, record it in docs/decisions/NNNN-title.md, and continue.
Things only the owner can do (accounts, credentials, payments, installing software such as Docker, legal): add them to an "Owner actions" list in PROGRESS.md, continue with everything that does not depend on them, and never mark a work package done while one of its acceptance items is unverified.

Stop conditions: Milestone A reached; Milestone B reached; end of Phase C; three failed review rounds; or nothing left that can proceed without an owner action.
When you stop, give a short report: what was completed, how to run and try it, the owner actions, and what `continue` will do next.
```

### Review prompt (optional outside review in another tool)

```
Review the main branch of the Ameen Platform against docs/plan/2-ARCHITECTURE.md and the work packages marked done in PROGRESS.md.
Check: every acceptance item is really met by a test that would fail if the feature were removed; no rule in Part 2 of docs/plan/3-BUILD_PLAN.md is broken; tenant isolation, fail-closed behaviour and module boundaries hold; no check was weakened to pass.
Run `npm run verify` yourself. Report only real defects, most serious first, each with file, line and a failing scenario. Do not rewrite the code.
```

---

## Part 2 — Rules for the builder

1. **Scope.** Work only in the new `ameen-platform` repository. The old repository (`../cs-sharia-advisor`) is a read-only reference for porting. Never copy from it: real organisation names or logos, collected knowledge-base content, customer data, `.env` values, database files, logs or archives. Demo tenants are `demo-bank`, `demo-hotel`, `demo-shop`, `demo-clinic`.
2. **One work package per branch.** Do not start the next one. Do not add features that are not in the work package.
3. **Tests first.** Each acceptance item is a test. A test must fail if the behaviour is removed. Never delete, skip or loosen a test to get green; fix the cause or report it.
4. **`npm run verify`** must pass at the end of every work package: typecheck, boundary check, unit and contract tests, banned-word check, pack evaluations, dependency audit.
5. **Dependencies.** Runtime dependencies allowed: one HTTP server library (`express`), one JSON-schema validator (`ajv`), database drivers (`pg`, `better-sqlite3`) as optional. Console: `react`, `react-dom`, `vite`. Anything else needs a decision record explaining why standard library code is not enough. No agent frameworks, ORMs or vendor SDKs; use `fetch` and SQL.
6. **Boundaries.** Packages import only from lower layers and only through another package's `index.ts`. Only `server` constructs concrete adapters. Only `kernel/crypto` imports `node:crypto`. Only `server` and `channels` import the HTTP library.
7. **No industry words in engine packages.** The banned-word check fails on bank, hotel or clinic vocabulary anywhere under `packages/` outside tests. Industry behaviour lives in `packs/`.
8. **Tenant scope.** No storage call without a tenant. The `store` API makes an unscoped call impossible to express.
9. **Fail closed.** Missing tenant, binding, credential, consent, policy or signature → refuse, return a governed message, write an audit record.
10. **Defaults run offline.** `STORE=memory`, `MODEL_PROVIDER=mock`, no network: the server boots and `npm run verify` passes.
11. **Size.** No source file over 400 lines; no function over 60. Split instead.
12. **Records.** Keep `PROGRESS.md` current. Put any non-obvious choice in `docs/decisions/`. Public behaviour gets a short section in `docs/`.
13. **Language and runtime.** TypeScript strict mode, ES modules, Node 24 LTS. Post-quantum functions are feature-detected and degrade with a recorded notice.
14. **Wording.** Never write "quantum-proof", "unhackable", "fully compliant" or "certified" in code, docs or UI. Say "post-quantum-ready", "designed to support compliance with …".

### Repository layout (created in WP00)

```
packages/{kernel,store,trust,policy,identity,packs,model-gateway,action-gateway,knowledge,agent-runtime,evals,channels,control-plane,server}
apps/{console,widget}
packs/{bank,hospitality,generic}        # clinic added in WP20
deploy/{docker,helm,compose,terraform/{azure,aws,gcp},openshift,vm}
tools/{check-boundaries.mjs,check-banned-words.mjs,verify-ledger.mjs}
docs/{plan,decisions,guides}
PROGRESS.md  AGENTS.md  package.json (npm workspaces)
```

---

## Part 3 — Work packages

Each lists goal, what to build, and acceptance tests. Port sources are paths under `../cs-sharia-advisor/platform-v4/`.

### Phase A — Foundation

**WP00 — Repository bootstrap**
- npm workspaces, strict `tsconfig` with project references, `node:test` runner through `tsx`, `npm run verify`.
- `tools/check-boundaries.mjs` (layer table from the architecture), `tools/check-banned-words.mjs`.
- GitHub Actions workflow running `verify` on every pull request. `AGENTS.md` summarising Part 2. `PROGRESS.md` listing WP00–WP23 as not started.
- Accept: empty packages build; a deliberate upward import and a banned word each make `verify` fail (tests prove it).

**WP01 — Kernel**
- Contracts: `Tenant`, `TurnRequest/Response`, `ActionDef`, `ActionBinding`, `PolicyDecision`, `Receipt`, `UiPayload`, error types with stable codes.
- Ports: `StoragePort` (kv, documents, events, jobs, vectors, blobs), `ModelPort`, `ActionExecutor`, `ConnectorAdapter`, `ChannelAdapter`, `SecretsPort`, `PolicyPort`, `IdentityPort`, `TelemetryPort`, `Clock`, `IdGenerator`.
- Tenant context (async-local) and `withTenant()`. Config schema validated at boot.
- Crypto registry: hash, MAC, signature, AEAD, KEM, random; every output carries an algorithm id; Ed25519 and AES-256-GCM always; ML-DSA-65 and ML-KEM-768 when the runtime has them.
- Accept: contract type tests; crypto round-trip and algorithm-id tests; tamper and wrong-algorithm rejection; config rejects unknown keys.

**WP02 — Store**
- Adapters: `memory`, `sqlite`, `postgres`. Every method takes a `TenantScope`; PostgreSQL also sets row-level security.
- Versioned migrations (`npm run migrate`), expand/contract only. Job queue with leases (`SKIP LOCKED`), change notifications (`LISTEN/NOTIFY`, polling fallback), pgvector with a brute-force fallback.
- A **conformance suite** every adapter must pass, including a cross-tenant suite: same ids in two tenants never collide or leak.
- Accept: suite green on all three adapters (PostgreSQL through a container in CI); removing a tenant filter anywhere fails the suite.

**WP03 — Trust**
- Per-tenant append-only ledger with hash chain; signed checkpoints; `Receipt` for every action (actor, tenant, action, argument hash, policy version, decision, confirmation proof, executor target, result hash, timings).
- Consent versions and records, retention schedules with a purge job, data-subject request workflow with a 30-day clock.
- `tools/verify-ledger.mjs`: offline verification of an exported ledger.
- Port from: `src/observability/audit*.ts`, `src/admin/sections/{consent,dsar}.ts`.
- Accept: tamper, reorder, deletion and truncation are each detected; one tenant's export verifies alone; purge leaves a verifiable chain.

**WP04 — Identity and policy**
- Tenant resolution (API key, token claim, host) with no fall-through on an invalid credential. API keys from 32 random bytes, stored hashed, constant-time compare.
- OIDC token verification with an algorithm allow-list, `kid` required, issuer/audience/time checks. Roles and permissions; customer token exchange port; agent identity with scopes.
- Policy engine: JSON rules (`when` with a fixed operator set over args, customer, channel, time, amount; `effect` allow | deny | confirm | step_up | escalate), built-in limits (amount ceilings, velocity), versioned rule sets. No `eval`.
- Maker–checker approvals and break-glass with reason and expiry, recorded in `trust`.
- Port from: `src/tenancy/`, `src/security/`, `src/admin/{rbac,auth,oidc,change-approvals}.ts`, `src/capabilities/action-limits.ts`.
- Accept: algorithm-confusion and `none` tokens rejected; maker cannot approve own change; rule evaluation table tests; policy version appears in receipts.

**WP05 — Model gateway**
- `ModelPort.generate/stream` with tool calling and JSON-schema output. Providers through `fetch`: OpenAI-compatible (covers many hosted and on-prem servers), Anthropic, Google, Azure; plus `mock`.
- Routing by task class → tier → provider with residency filter, allow-list, budgets (daily, monthly), fallback chain, usage ledger, response cache on anonymised input, output caps.
- PII detection and reversible anonymisation around every call when the tenant requires it. Secrets by reference with adapters: env, file, Azure Key Vault, AWS Secrets Manager, Google Secret Manager, Vault.
- Port from: `src/llm/`, `src/privacy/`, `src/secrets/`, `config/model-router.json`.
- Accept: provider contract tests against recorded fixtures; residency violation refused; budget exhaustion falls back then refuses; no raw PII in any outbound request (test inspects the wire).

**WP06 — Action gateway**
- Pipeline: validate args → policy → (confirm) → resolve binding → executor → mask → receipt.
- Binding resolution: tenant binding → pack default → fixture only if `tenant.mode === 'demo'`.
- Executors: `connector` (REST, PostgreSQL, SQL Server, CSV, Excel), `pack` (hook), `fixture`. Reads and writes; writes need an approved binding, a non-read-only connector, and confirmation for high risk.
- Declarative argument and result mapping (JSON pointers and templates). Idempotency keys, timeouts, read-only retries, circuit breaker per connector, result size cap, field masking, outbound SSRF guard.
- Confirmation tokens bound to tenant, customer, session and argument hash; single use; expiry.
- Port from: `src/connectors/`, `src/capabilities/` (structure only; bank resolvers go to the bank pack), `src/orchestrator/{confirm,pending-actions}.ts`.
- Accept: against a local mock REST system — read, confirmed write, duplicate confirm executes once, wrong-session confirm refused, live tenant without binding refuses, private-range URL refused, masked fields never leave the gateway.

**WP07 — Packs**
- Pack format v2 (JSON, schema-validated): agents, sub-agents, actions with `slots`, routing hints, default bindings, UI component references, rulebook, disclosures, retention defaults, autonomy defaults, workflows, `evals/`. Optional `hooks/` TypeScript for what cannot be data.
- Signed pack manifests; loader verifies signature; tenant overlays add or override actions and routing without editing the pack.
- Port `bank`, `hospitality`, `generic` from `packs/`; move bank-specific engine logic (Sharia advisor, next-best-action, finance catalogue, bank resolvers, slot rules) into the bank pack. Move golden sets from `benchmark/sets/` into each pack's `evals/`.
- Accept: three packs load and validate; a modified pack fails signature; banned-word check green; overlay test.

**WP08 — Agent runtime**
- Durable turn engine: each turn is a sequence of events in the store; a crashed turn resumes or fails cleanly.
- Strategies behind one interface: fast path, routed (rules first, model classify on low confidence), planned reads (bounded tool loop). Autonomy ceiling from tenant and action.
- Generic slot filling from action `slots`; dialogue state; multi-intent; grounding verifier (every number, date and name in the answer traces to an action result or cited knowledge); input and output guards; kill switch and safe mode.
- Port from: `src/orchestrator/` (behaviour, not structure), `src/security/guardrail.ts`.
- Accept: each pack's routing, slot-fill, multi-intent, adversarial and grounding sets meet or beat the last v4 reports; a model that invents a figure is caught; a tool result containing instructions changes nothing.

**WP09 — Server, web channel, widget**
- Composition root reading config and wiring adapters. `ROLE=all|edge|worker`. `/livez`, `/readyz`, graceful drain.
- Public API (`/v1/chat`, `/v1/chat/stream` as server-sent events, `/v1/chat/confirm`, `/v1/disclosure`, `/v1/consent`) with an `openapi.json`. Rate limits and size limits per tenant and customer.
- `web` channel adapter; `apps/widget` embeddable by one script tag with origin allow-list; UI component registry ported from `ui-components/`.
- Accept: end-to-end script for each demo tenant; two nodes on PostgreSQL with a rolling restart under 200 concurrent sessions lose no turn and no pending confirmation.

**Milestone A:** clean platform at v4 parity, isolation and zero-downtime proven.

### Phase B — Pilot-ready

**WP10 — Control plane and console**
- Admin API over `store`: tenants, keys, packs, actions and bindings, connectors, policies, models, guardrails, approvals, usage, conversations, complaints, consent, data requests. Sections exist only where a runtime exists.
- Config as code: export and import a tenant as a signed bundle; import goes through approval; one-step rollback.
- Port `admin-v3` to `apps/console`; add a read-only **auditor** role and portal.
- Accept: API E2E for every section; role matrix tests; export → wipe → import reproduces the tenant.

**WP11 — Connect your own systems**
- OpenAPI 3 import → operations listed, fields classified for PII, draft actions and bindings generated.
- MCP client executor (Streamable HTTP, tool list and call, per-tenant allow-list, credentials by reference). Tools are invisible to agents until mapped to an action with a risk tier and approved.
- Console wizard: choose pack → brand and disclosure → connect → map with live preview → sandbox chat → submit → approve → live.
- Accept: automated E2E with a mock OpenAPI server and a mock MCP server reaches a confirmed write in chat without touching code.

**WP12 — Knowledge**
- Ingest files and URLs per tenant; chunk, embed through the model gateway, store in vectors; hybrid keyword + vector retrieval; access labels; freshness and source; answers carry citations. Approved-answer store (fast path).
- Accept: retrieval evaluation set per pack; cross-tenant retrieval impossible; an uncited claim is caught by the verifier.

**WP13 — Evaluations and model upgrade pipeline**
- Runner for pack evaluation sets with thresholds; synthetic-customer simulation from scenario files; red-team suite (prompt injection, data exfiltration, cross-tenant, policy bypass, jailbreak).
- Model lifecycle: register → offline run → shadow → canary → promote or roll back, with a signed report in the model inventory. Planned-actions strategy (L3) enabled behind this gate.
- Accept: a deliberately worse mock model is rejected offline; a regression in canary rolls back automatically; reports appear in the auditor portal.

**WP14 — Deploy anywhere**
- Distroless non-root image; Helm chart (probes, autoscaling, disruption budgets, network policies, OpenShift Route and restricted-policy compatibility); Compose for one machine; systemd + Caddy recipe.
- OpenTofu modules for Azure, AWS and Google creating database, key store, identity wiring and either the cluster release or the serverless service (Container Apps, ECS Fargate, Cloud Run with Firebase Hosting).
- Release workflow: verify → build → scan → SBOM → sign → publish → deploy job or GitOps manifest bump. Blue/green and rolling documented and scripted. Backup and restore script with ledger verification.
- Accept: chart installs on a local Kubernetes cluster in CI and passes the end-to-end script; chart lints under OpenShift restricted constraints; each module passes `validate` and a plan against a mock; restore drill test.

**WP15 — Observability, operations and audit evidence**
- OpenTelemetry traces, metrics and logs over OTLP using GenAI conventions, tenant-tagged, PII-free. Dashboards, service objectives and alert rules as code; runbooks for the top incidents.
- Cost and quality views in the console. Security event export for a SIEM.
- Evidence packs: a mapping table from platform controls to ISO 42001, NIST AI RMF, EU AI Act, GDPR/PDPL, CBUAE, SOC 2 / ISO 27001, generating a dated bundle of records per tenant.
- Accept: a traced turn shows model and action spans; logs contain no detected PII (test scans output); evidence pack generated for `demo-bank` and verified with the ledger tool.

**WP16 — Security hardening**
- Envelope encryption of sensitive fields and transcripts with per-tenant keys wrapped by the key service; rotation; crypto-shredding on tenant deletion.
- Hybrid post-quantum key exchange at the edge documented and checked by a script for each deployment recipe; dual-signed ledger checkpoints.
- Threat model (STRIDE per layer, OWASP LLM Top 10), each control linked to its test. Abuse controls review. Secret scanning and dependency audit gates. Penetration-test preparation notes.
- Accept: red-team suite green; deleted tenant's data unreadable; every threat-model control has a passing linked test.

**Milestone B:** ready for a supervised pilot with a real customer.

### Phase C — Product

**WP17 — Rules, workflows, human handoff.** Console editor for policy rules with simulation against past receipts. Workflow engine (steps: action, ask, approval, wait, notify, branch) durable in the store; packs and tenants ship workflows. Handoff to a human queue with summary; agent-assist view. Accept: a multi-step approval workflow survives a restart; a rule change shows its effect on history before approval.

**WP18 — WhatsApp and voice.** WhatsApp adapter (webhook verification, rich UI degraded to buttons and lists). Voice adapters behind a provider port: browser speech-to-speech, then inbound telephony. Figures and actions always come from governed turns. Accept: same scenario passes on web, WhatsApp simulator and simulated call; high-risk action needs explicit spoken or tapped confirmation.

**WP19 — Product surface.** Metering → plans and limits → billing provider behind a port. Self-serve sign-up creating a demo tenant. Edition documentation. Pack, connector and channel authoring guides. Accept: sign-up to first sandbox answer without staff involvement; usage matches the ledger.

**WP20 — Fourth industry: clinic pack.** Appointments, clinic information, billing, report availability, reminders; clinical questions refused and handed off; `health` data class. Accept: the pull request changes nothing under `packages/`.

### Phase D — Frontier (build when a customer asks)

**WP21 — Outbound outreach.** Campaigns for calls and messages: purpose, audience from a connector, script bound to a workflow, maker–checker approval, per-customer consent, calling hours and do-not-contact rules by jurisdiction, AI disclosure at start, kill switch. Cannot be enabled without a consent source.

**WP22 — Customers' own AI agents.** Serve governed actions as an MCP server and an A2A endpoint. Agent identity verification, delegated scopes, signed mandates with limits (AP2-compatible), per-agent risk rating, L4 autonomy inside a mandate. Separate rate limits and receipts marked as agent-initiated.

**WP23 — Enterprise options.** Additional database adapters (SQL Server, Oracle) passing the conformance suite; SCIM user provisioning; external policy engine adapter (OPA or Cedar); hardware-key and bring-your-own-key options; multi-region active–passive.

---

## Part 4 — Which model builds what

I can judge Claude models directly. I have no first-hand measure of the current Grok or Composer versions, so their roles below are chosen to be safe whatever their level: tasks where a mistake is cheap, or where an independent opinion is the point.

| Work | Builder | Reviewer | Why |
|---|---|---|---|
| WP01 kernel, WP03 trust, WP04 identity/policy, WP06 action gateway, WP08 agent runtime, WP16 security | **Fable** | Opus | Contracts and security decisions that everything else inherits; mistakes here are the most expensive |
| WP00, WP02, WP05, WP07, WP09–WP15, WP17–WP20 | **Opus** | Fable | Well-specified implementation against existing contracts |
| Console screens, Helm/Terraform boilerplate, docs, small fixes inside a merged work package | **Sonnet** (or Composer if you drive it by hand) | Opus | Fast and cheap for mechanical edits |
| Optional outside review at Milestone A and B | **Grok** | — | A model from a different vendor makes different mistakes, which is what a reviewer is for |
| WP21–WP23 | Fable designs, Opus builds | Fable | New territory; design first |

Rules of thumb: one builder per work package from start to finish; the reviewer is always a different model; never let two builders work on the same package at once; if a builder fails the same acceptance item twice, hand that item to Fable with the failing output.
