# Ameen Platform — Architecture

Date: 2026-12-23. This document is binding for the build. Where the build plan and this document disagree, this document wins.

Diagrams are Mermaid; open the Markdown preview to see them.

---

## 1. Principles

1. **The model proposes; the platform decides, executes and records.** No model output carries authority. Every action passes through policy.
2. **Everything behind a port.** Database, model, secrets, identity provider, channel, policy engine, telemetry backend and cloud are adapters behind an interface with a shared conformance test suite. Swapping one never touches another module.
3. **Behaviour is data.** Agents, actions, routing, slots, policies, workflows, disclosures and evaluation sets live in versioned, signed packs and tenant configuration. The engine contains no industry vocabulary.
4. **Tenant everywhere.** Tenant identity is in every key, row, log line, audit record and encryption key. Enforced by the storage layer, not by convention.
5. **Fail closed.** Missing tenant, binding, credential, consent or policy means refuse and record. Demo data is only reachable by tenants marked `demo`.
6. **Evidence by default.** Every action emits a signed receipt. Every configuration change is approved, versioned and reversible.
7. **Evaluations gate change.** A model, prompt, pack or policy change ships only if the evaluation sets pass.
8. **Boring infrastructure.** One container image, one database (PostgreSQL), no mandatory queue, cache or framework. Open standards at every edge: OIDC, OpenAPI, MCP, A2A, OpenTelemetry, SCIM.

---

## 2. System context

```mermaid
flowchart LR
  subgraph People
    C[Customer]
    S[Business staff]
    A[Auditor or regulator]
  end
  CA[Customer's own AI agent]

  subgraph Ameen["Ameen Platform"]
    CH[Channels]
    RT[Agent runtime]
    AG[Action gateway]
    MG[Model gateway]
    KN[Knowledge]
    TR[Trust]
    CP[Control plane and console]
  end

  subgraph Tenant["Business systems"]
    API[APIs and MCP servers]
    DB[(Databases and files)]
    IDP[Identity provider]
  end

  M[Model providers: cloud or on-prem]

  C --> CH
  CA -->|MCP or A2A| CH
  CH --> RT
  RT --> AG
  RT --> MG
  RT --> KN
  AG --> API
  AG --> DB
  MG --> M
  S --> CP
  A --> TR
  CP --> IDP
  AG --> TR
  RT --> TR
```

---

## 3. Layers and modules

Dependencies point downward only. Each module is its own package with a public `index.ts`; a boundary check in CI rejects any other import.

```mermaid
flowchart TB
  subgraph L5["L5 Edge"]
    server[server: composition root, HTTP, roles]
    channels[channels: web, SSE, widget, WhatsApp, voice, agent-facing]
    control[control-plane: admin API, config as code, approvals]
  end
  subgraph L4["L4 Runtime"]
    runtime[agent-runtime: turn engine, strategies, dialogue, verifier, workflows]
    evals[evals: runner, simulation, shadow, canary, red team]
  end
  subgraph L3["L3 Gateways"]
    action[action-gateway: actions, bindings, executors, connectors, MCP]
    model[model-gateway: routing, residency, budgets, privacy, cache]
    knowledge[knowledge: ingestion, retrieval, citations]
  end
  subgraph L2["L2 Foundations"]
    identity[identity: OIDC, tenant resolution, RBAC, agent identity]
    policy[policy: decision engine, rules, limits]
    trust[trust: audit ledger, receipts, consent, retention, DSAR, evidence]
    packs[packs: loader, registry, signing, overlays]
    store[store: PostgreSQL, SQLite, memory + conformance suite]
  end
  subgraph L1["L1 Kernel"]
    kernel[kernel: contracts, ports, errors, tenant context, crypto registry, config schema]
  end
  L5 --> L4 --> L3 --> L2 --> L1
```

| Module | Responsibility | Sellable alone |
|---|---|---|
| `kernel` | Types and port interfaces; tenant context; algorithm-tagged crypto; config schema. No I/O | — |
| `store` | Key-value, documents, event log, job queue, vectors, blobs. Tenant scoping and row-level security enforced here | — |
| `trust` | Per-tenant hash-chained audit ledger, signed checkpoints, action receipts, consent, retention, data-subject requests, evidence packs, offline verifier | Yes |
| `policy` | Decides allow / deny / confirm / step-up / escalate from declarative rules; limits; dual control | Part of Action Gateway |
| `identity` | Admin sign-in (OIDC), customer token exchange, API keys, roles, agent identity | — |
| `packs` | Loads signed industry packs and tenant overlays; one registry per tenant | — |
| `model-gateway` | One `ModelPort` for all providers: tools, structured output, streaming; routing by task, residency, budget; PII anonymisation; cache; fallback | Yes |
| `action-gateway` | The only path to a business system. Binding resolution, executors (REST, SQL, files, MCP, pack hook), confirmation, idempotency, masking, circuit breakers; also serves governed actions as an MCP server | Yes |
| `knowledge` | Tenant knowledge ingestion, hybrid retrieval with access control, citations | — |
| `agent-runtime` | Durable turn engine; strategies; slot filling; grounding verifier; workflows; human handoff | — |
| `evals` | Evaluation runner, synthetic-customer simulation, shadow and canary for models, red-team suite | — |
| `channels` | Adapters that turn a channel message into a turn and back | — |
| `control-plane` | Admin API, approvals, config-as-code import/export, onboarding | — |
| `server` | Wires adapters to ports from configuration. The only place that knows concrete classes | — |

Apps: `apps/console` (React admin and auditor console), `apps/widget` (embeddable chat). Content: `packs/*`. Delivery: `deploy/*`.

Technology calls: TypeScript on Node 24 LTS; runtime dependencies limited to an HTTP server library and a JSON-schema validator plus optional database drivers; no agent framework, ORM or vendor SDK (plain `fetch`, plain SQL). Tests on `node:test`.

---

## 4. One conversation turn

```mermaid
sequenceDiagram
  participant U as Customer
  participant CH as Channel adapter
  participant RT as Turn engine
  participant MG as Model gateway
  participant PO as Policy
  participant AG as Action gateway
  participant SY as Business system
  participant TR as Trust

  U->>CH: message
  CH->>RT: turn (tenant, customer, session, channel)
  RT->>RT: input guard, load session, pick strategy
  RT->>MG: plan (only if strategy needs a model)
  MG-->>RT: proposed action + arguments
  RT->>AG: request action
  AG->>PO: decide(tenant, customer, action, args, context)
  PO-->>AG: allow | confirm | step-up | deny | escalate
  alt confirm
    AG-->>U: confirmation card
    U->>AG: confirm (bound to tenant, customer, session)
  end
  AG->>SY: execute (idempotency key, timeout)
  SY-->>AG: result
  AG->>TR: signed action receipt
  AG-->>RT: masked result
  RT->>RT: verifier: every figure traces to a result
  RT->>MG: compose answer (anonymised)
  RT-->>CH: answer + UI payload (streamed)
  CH-->>U: rendered for the channel
  RT->>TR: turn record
```

**Strategies** (the engine picks per turn; the tenant's autonomy dial sets the ceiling):

| Level | Strategy | Model involvement |
|---|---|---|
| L0 | Fast path | None: approved answer |
| L1 | Routed | Rules route; model only classifies when rules are unsure and composes the wording |
| L2 | Planned reads | Model chooses among the agent's read-only actions, bounded steps and tokens |
| L3 | Planned actions | Model may propose writes; policy and customer confirmation always apply |
| L4 | Mandated | Acts without per-action confirmation inside a signed limit the customer granted |

Tool results are data. They are never merged into instructions and cannot trigger another action by themselves.

---

## 5. Trust and compliance

```mermaid
flowchart LR
  E[Every action and config change] --> L[Per-tenant hash-chained ledger]
  L --> K[Signed checkpoints: Ed25519 + ML-DSA when available]
  L --> R[Action receipts]
  R --> P[Auditor portal: read-only]
  K --> V[Offline verifier CLI]
  L --> X[Evidence packs by framework]
  X --> F1[ISO 42001 / NIST AI RMF]
  X --> F2[EU AI Act / GDPR]
  X --> F3[CBUAE / SAMA / PDPL]
  X --> F4[SOC 2 / ISO 27001]
```

| Requirement | How the platform meets it |
|---|---|
| Tell people they are talking to AI (EU AI Act Art. 50, in force since Aug 2026; CBUAE bilingual disclosure) | Disclosure per tenant and language at session start; recorded |
| Human oversight | Confirmation, step-up, escalation, handoff, kill switch and safe mode |
| Data residency | Region tags on tenants, models, connectors and storage; gateway refuses cross-region calls |
| Privacy (PDPL, GDPR) | PII anonymised before any model; consent versions; retention schedules; data-subject requests with a clock; per-tenant keys allow crypto-shredding |
| Model risk management | Model inventory, validation records, evaluation reports per version, upgrade pipeline evidence |
| Change control / segregation of duties | Maker–checker approvals, break-glass with expiry, all on the ledger |
| Outsourcing and operational resilience (e.g. DORA, CBUAE outsourcing) | Exit export of all tenant data and config, documented recovery objectives, incident records |
| Card data | Card numbers are detected and tokenised at the edge; the platform stays out of PCI scope |
| Health data (clinic pack) | `health` classification with stricter masking and retention; clinical advice refused by scope guard |
| Accessibility | Console and widget meet WCAG 2.2 AA, including right-to-left |

The platform does **not** make credit, underwriting or medical decisions. Those are high-risk uses under the EU AI Act and are out of scope by design.

### Security design

- **Identity:** admins via OIDC (Entra, Okta, Keycloak, Firebase); customers via the tenant's own identity with token exchange so every downstream call runs as the customer; each agent has its own identity and scopes.
- **Secrets:** references only (`env`, file, Azure Key Vault, AWS Secrets Manager, Google Secret Manager, HashiCorp Vault). Values never stored or returned.
- **Encryption:** TLS everywhere; envelope encryption of sensitive fields with a key per tenant, wrapped by the customer's key service (bring-your-own-key).
- **Crypto agility:** every hash, signature and ciphertext stores its algorithm identifier; algorithms rotate without data migration. Post-quantum: hybrid key exchange (X25519MLKEM768) at the edge and ML-DSA signatures on ledger checkpoints where the runtime supports them. The claim is "post-quantum-ready", never "quantum-proof".
- **AI-specific:** input and output guards, tool-output isolation, per-agent least privilege, bounded loops, SSRF guard on all outbound targets, red-team suite in the release gate (OWASP LLM Top 10 mapping).
- **Supply chain:** two runtime dependencies, lockfile installs, software bill of materials, signed images and signed packs.

---

## 6. Staying current as AI advances

```mermaid
flowchart LR
  N[New model registered] --> O[Offline: all pack evaluation sets]
  O -->|pass| SH[Shadow on live traffic, no customer effect]
  SH -->|report| CN[Canary: small share]
  CN -->|approve| PR[Promote]
  O -->|fail| RJ[Rejected with report]
  CN -->|regression| RB[Automatic rollback]
```

- Model identifiers exist only in gateway configuration. Nothing else names a model or vendor.
- New capability types (better tool use, computer use, speech-to-speech, on-device) arrive as new `ModelPort` features or new strategies; policy, trust and packs are untouched.
- Protocol adapters at the edges (MCP, A2A, AP2, UI standards) are replaceable; the internal contracts are ours and stable.
- The autonomy dial lets each tenant adopt new model ability at its own pace.

---

## 7. Deployment

One OCI image (distroless, non-root, read-only filesystem, runs under OpenShift's restricted policy with an arbitrary user id). The same image runs in every topology; `ROLE=all|edge|worker` selects what it does.

```mermaid
flowchart TB
  subgraph CI["Release pipeline"]
    T[Test + evaluation gates] --> B[Build image]
    B --> SC[Scan + SBOM + sign]
    SC --> RG[(Registry)]
  end
  RG --> H[Helm chart]
  RG --> SV[Serverless recipes]
  RG --> VM[Single VM recipe]
  H --> K1[OpenShift]
  H --> K2[AKS]
  H --> K3[EKS]
  H --> K4[GKE or any Kubernetes]
  SV --> S1[Azure Container Apps]
  SV --> S2[AWS ECS Fargate]
  SV --> S3[Google Cloud Run + Firebase Hosting]
  VM --> V1[systemd + Caddy, on-prem or cloud]
```

| Target | Packaging | Database | Secrets | Identity |
|---|---|---|---|---|
| OpenShift (OCP) | Helm chart + Route | Operator-managed or external PostgreSQL | Vault or sealed secrets | Keycloak / corporate OIDC |
| Azure | Helm on AKS, or Container Apps | Azure Database for PostgreSQL | Key Vault | Entra ID |
| AWS | Helm on EKS, or ECS Fargate | RDS / Aurora PostgreSQL | Secrets Manager | Cognito / corporate OIDC |
| Google / Firebase | Helm on GKE, or Cloud Run behind Firebase Hosting | Cloud SQL / AlloyDB | Secret Manager | Firebase Auth / Identity Platform |
| Any Kubernetes / on-prem | Helm chart | Customer PostgreSQL | Vault or files | Customer OIDC |
| Single VM / laptop | Compose or systemd | SQLite or local PostgreSQL | Files | Built-in dev sign-in |

I read "ocp" as Red Hat OpenShift. If you meant Oracle Cloud, the Helm chart on its Kubernetes service covers it the same way.

Infrastructure as code: OpenTofu/Terraform modules per cloud create database, key store, identity wiring and the cluster or serverless service. Delivery: GitHub Actions builds, tests, scans, signs and publishes; environments pull by GitOps (Argo CD or Flux) or by the pipeline's deploy job. Rolling and blue/green updates; database changes are expand → deploy → contract so any release can roll back.

**Zero downtime:** nodes hold no state that matters; readiness and liveness probes; on shutdown a node stops taking new turns, finishes those in flight, then exits; configuration and pack changes propagate through the database, not file watchers.

### Database decision

PostgreSQL is the production database, because one engine covers relational data, row-level tenant security, vectors (pgvector), queues and change notification, and every cloud and OpenShift offer it managed. SQLite serves single-node installs and development. The `store` port has a conformance suite, so another engine (SQL Server, Oracle) is added only when a signed customer requires it, and it must pass the same suite. Firestore is dropped.

Related ports: blob storage (filesystem, S3-compatible, Azure Blob, Google Cloud Storage); optional Redis-compatible cache for very high volume.

---

## 8. Operations: monitoring and audit

| View | For | Contents |
|---|---|---|
| Telemetry (OpenTelemetry, GenAI conventions) | Engineers | Traces per turn across model and action calls; metrics; structured logs. Exports to any backend: Azure Monitor, CloudWatch, Google Cloud Operations, Grafana, Datadog, Dynatrace |
| Service objectives | Operations | Turn latency, error rate, action success, model fallback rate, cost per conversation; alerts and runbooks shipped as code |
| Quality | Product owner | Resolution, escalation, grounding failures, guardrail blocks, evaluation trend per pack and model |
| Cost | Finance | Tokens and spend per tenant, model and channel; budgets and alerts |
| Auditor portal | Internal audit, regulator | Read-only: receipts, change approvals, model inventory, consent, data-subject requests, ledger integrity check, evidence packs |
| Security | Security team | Sign-ins, privilege use, break-glass, blocked attacks, red-team results; export to the customer's SIEM |

Backups: scheduled database and blob backups with a tested restore script that verifies the ledger chain after restore. Recovery objectives are documented per edition.

---

## 9. What is reused from v4

| From v4 | Goes to | Change |
|---|---|---|
| `tenancy/` | `identity`, `kernel` | Tenant model kept; scoping moves into `store` |
| `llm/router/`, providers, cost policy, cache, usage ledger | `model-gateway` | New `ModelPort` with tools, schema output, streaming |
| `privacy/` | `model-gateway` | As is, with tests |
| `secrets/` | `kernel` port + adapters | Add AWS and Vault |
| `connectors/` adapters | `action-gateway` | Add write `invoke`; wired to chat |
| `admin/` RBAC, approvals, sections | `control-plane` | Stores move to `store`; config-only sections dropped until they have a runtime |
| `observability/audit*` | `trust` | Per-tenant chains, signatures, receipts |
| `orchestrator/` dialogue, verifier, confirm | `agent-runtime` | Re-implemented behind strategies; bank logic moves to the bank pack |
| `packs/*` | `packs/*` | Pack format v2: declarative slots and routing; no real brand or collected content |
| `benchmark/sets/*.jsonl` | pack `evals/` | Kept as the regression baseline |
| `admin-v3` | `apps/console` | Ported section by section |
| Firestore store, `experience/realtime.ts`, fixture fallback for live tenants, regex-only routing | — | Dropped |
