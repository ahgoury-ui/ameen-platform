# Ameen Platform — Strategy and Roadmap

Date: 2026-12-23. Read this first, then [2-ARCHITECTURE.md](2-ARCHITECTURE.md). The build instructions are in [3-BUILD_PLAN.md](3-BUILD_PLAN.md).

"Ameen" is the working product name already used in v4. Change it freely; nothing depends on it.

---

## 1. The decision

Build the product as a **new, clean codebase in a new repository**, designed contract-first, and port the proven parts of v4 into it module by module. v3 and v4 stay where they are as the running prototype and demo.

This replaces my earlier advice to refactor v4 in place. Three reasons:

1. **The core has to change anyway.** v4's routing is regular-expression based and its engine is hard-wired to banking. Both are the wrong foundation for a multi-industry product that must improve as models improve. The parts worth keeping (tenancy, model router, privacy engine, secrets, connectors, approvals, audit chain, the three packs, the golden test sets) move across almost unchanged.
2. **This repository cannot be sold.** It contains a real bank's name in about 290 files, collected knowledge-base content, logs, database files and deployment archives. A buyer's due diligence would stop there. A clean repository with clean history removes the problem.
3. **With coding agents, writing code is cheap and verifying it is expensive.** A clean design with tests written first is faster to verify than untangling 18,000 untested lines.

**Before anything else — check who owns this code.** The git author is a bank developer identity and the package author is a bank's digital unit. If any of this was written under an employment or client contract, that contract may give them the rights. Get that answered in writing (or by a lawyer) before selling. The clean-repo approach helps only if you are free to reuse the ideas and your own code.

---

## 2. What the product is

**A governed AI agent platform that a regulated business can run anywhere, connect to its own systems in a day, and prove to its auditor.**

A business (bank, hotel, clinic, insurer, retailer) gets an AI agent that talks to its customers on chat, WhatsApp and voice, reads from and acts on the business's own systems, and follows the business's rules. Every action is authorised by policy, confirmed where required, and recorded with evidence.

### The principle that keeps it from going stale

> **The model proposes. The platform decides, executes and records.**

Models change every few months. The platform never depends on one. What we own and what lasts:

| Durable asset | Why a new model does not replace it |
|---|---|
| Integrations and the catalogue of governed actions | A better model still needs safe, authorised access to the customer's systems |
| Policy, identity, consent, confirmation | Regulators hold the business responsible, not the model |
| Evidence (audit ledger, action receipts) | Required whatever model is used |
| Evaluation sets and the model-upgrade pipeline | This is how a new model is adopted safely in days |
| Industry packs and rulebooks | Domain knowledge and regulatory mapping |

Two mechanisms make the product *stronger* when a better model ships:

- **Model upgrade pipeline.** Register a new model → run every pack's evaluation set offline → shadow it on live traffic with no customer effect → canary on a small share → promote. One report, one approval.
- **Autonomy dial**, set per action and per tenant: L0 scripted answer → L1 model chooses the route → L2 model plans read-only steps → L3 model plans actions, customer confirms → L4 acts alone inside a signed limit. As models earn trust, the tenant turns the dial. Governance does not change.

---

## 3. Market: who is already there

Findings from market research on 2026-12-23 (sources at the end; most are vendor-written, so treat numbers as rough).

| Group | Examples | Strength | Where they leave room |
|---|---|---|---|
| AI-native customer agents | Sierra, Decagon, Ada, Fin | Polish, resolution rates, outcome pricing | US-hosted SaaS; reported entry around $50k–$150k+ per year; no on-prem; limited Arabic |
| Contact-centre platforms | NiCE Cognigy, Kore.ai, Parloa, PolyAI | Voice, scale, some on-prem | Heavy, long projects, expensive |
| Suite vendors | Salesforce Agentforce, Microsoft, Google, ServiceNow | Bundled with systems customers already own | Tied to their own stack and cloud |
| Banking specialists | Backbase (acquired Kasisto in June 2026), Glia, interface.ai, Posh | Banking integrations | Mostly US credit unions; now tied to a digital-banking suite |
| MCP / agent gateways | Kong, Traefik, Bifrost, AWS AgentCore, Azure API Management | Tool access control | Infrastructure only; no agent, no industry knowledge. Crowded |
| GCC "sovereign AI" vendors | Several regional firms | Local presence, Arabic | Mostly services-led; thin governance evidence |

Two facts matter most:

- A November 2026 survey of UAE and Saudi enterprises reported that 75% run customer-facing AI agents but only **10% are scaling governed agentic AI**. The gap in the market is governance and proof, not another chatbot.
- Open protocols have settled: MCP for tools, A2A for agent-to-agent, AP2 for agent payments (still early), with "Know Your Agent" emerging for verifying customers' own AI agents. Banks have no product for this yet.

### An honest view of "way ahead in all aspects"

You will not be ahead of Sierra or Salesforce in every aspect. They have hundreds of engineers and large reference customers. Trying to match them feature for feature loses. You win by being clearly best on a few things their architecture and business model prevent them from doing, for buyers who need exactly those things.

---

## 4. Where we win

Seven differentiators, in order of importance. The first four are needed for the first sale.

1. **Runs anywhere, including fully inside the customer's walls.** One container image; any Kubernetes (OpenShift, AKS, EKS, GKE), serverless, or a single VM; on-premises and air-gapped with open-weight models. The US leaders do not offer this, and GCC regulators and banks ask for it.
2. **Proof, not promises.** Every action produces a signed *action receipt*: who asked, which policy version allowed it, what the customer confirmed, what was sent to the core system, what came back. An auditor portal and one-click evidence packs map these to the frameworks auditors use (ISO 42001, NIST AI RMF, EU AI Act, CBUAE, PDPL, SOC 2).
3. **Connect your own systems in a day.** Upload an OpenAPI file or point at an MCP server; map operations to governed actions in the console; test in a sandbox; approve; live. No code.
4. **Never tied to a model.** Model upgrade pipeline and autonomy dial (section 2). Any provider, residency rules, budgets, automatic fallback.
5. **Industry packs with the rulebook built in.** Islamic banking with a Sharia review workflow (rare anywhere), hospitality, clinics, a generic business pack. A new industry is a data folder, not a project.
6. **Arabic and English as equals**, including right-to-left UI, bilingual disclosure, and voice.
7. **Ready for customers' own AI agents** (roadmap). The same governed actions exposed to a customer's personal AI assistant through MCP/A2A, with agent identity checks and signed spending mandates. Almost nobody offers this to banks today; it will be asked for within two years.

What we deliberately do **not** compete on: the largest voice contact centres, building our own models, a general developer framework, or a standalone MCP gateway business (crowded; ours is a feature of the product).

---

## 5. Who buys, and in what order

| Stage | Buyer | Why they buy | How we sell |
|---|---|---|---|
| 1. Beachhead | Mid-size regulated firms in the GCC: Islamic and tier-2/3 banks, finance companies, exchange houses, takaful | Must keep data in-country, must satisfy the central bank, cannot afford or wait for a $300k project | Through a local systems integrator or core-banking partner; dedicated or on-prem edition |
| 2. Volume | Hotels, clinic groups, retailers, education | Want WhatsApp + web agent connected to their booking/ordering system quickly | Self-serve SaaS and agencies; packs do the work |
| 3. Large deals | Tier-1 banks, government, telecom | Sovereign deployment + audit evidence + model independence | With an integrator as prime contractor; needs certifications (below) |

Multi-tenancy serves all three: many businesses on the shared service, and inside one large customer it separates countries, business lines, brands and dev/test/production.

### Editions (same code)

| Edition | Hosting | Customer |
|---|---|---|
| Cloud | We host, shared, regional | Stage 2 |
| Dedicated | Single-customer instance in their cloud account or region | Stage 1 and 3 |
| Private | Customer's own data centre or air-gapped, open-weight models | Banks, government |

### Pricing shape

Platform fee by edition + usage (conversations, voice minutes) + optional resolved-outcome pricing. Private edition is an annual licence with support. Set actual prices after the first three pilots; the published competitor floor suggests there is room well below $50k per year for mid-size buyers.

### Can layers be sold separately?

Yes, three of them, later: the **Action Gateway** (governed tool/MCP access), the **Model Gateway** (routing, residency, budgets, privacy), and the **Trust module** (audit ledger, receipts, evidence packs). The architecture keeps them as independent packages so this is a packaging decision, not a rebuild. Lead with the whole product; a solo company selling infrastructure parts into a crowded market is a harder road.

---

## 6. What the company needs besides code

Big buyers reject vendors on these before they look at features:

| Need | When |
|---|---|
| Clear IP ownership, a legal entity, standard contract, data-processing agreement, sub-processor list | Before the first pilot |
| Independent penetration test and a published security overview | Before the first paid deal |
| ISO 27001 or SOC 2 Type II | Start during first pilots; needed for stage 3 |
| ISO 42001 (AI management system) | After the above; strong differentiator in 2027 |
| Support hours, incident process, uptime commitment, exit/data-return plan (banks' outsourcing rules require it) | Before stage 1 contracts |
| A partner that can be prime contractor | Stage 1 and 3 |

The product generates most of the technical evidence these need (work package 15).

---

## 7. Roadmap

Durations are estimates assuming you run coding agents most days. Work-package numbers refer to the build plan.

| Phase | Outcome | Work packages | Estimate |
|---|---|---|---|
| **A. Foundation** | Clean platform at parity with v4, tenant isolation proven, bank + hotel + generic packs passing their test sets | WP00–WP09 | 5–7 weeks |
| **B. Pilot-ready** | Console, connect-your-own-API, knowledge, evaluation and model-upgrade pipeline, deploy to any cloud, monitoring, auditor evidence, security hardening | WP10–WP16 | 6–8 weeks |
| **C. Product** | Rules and workflows, WhatsApp and voice, billing and self-serve, fourth industry pack | WP17–WP20 | 5–6 weeks |
| **D. Frontier** | Outbound calls and messages with consent, customers' own AI agents (MCP/A2A, agent identity, mandates), extra databases and enterprise options on demand | WP21–WP23 | as deals require |

Start pilot conversations during phase B, not after phase C.

### Main risks

| Risk | Response |
|---|---|
| IP ownership unclear | Resolve first (section 1) |
| Scope grows faster than one person can verify | Strict order, one work package at a time, automatic gates; nothing ships without its tests |
| Large vendors add on-prem or Arabic | Stay ahead on evidence, speed of integration and packs; partner locally |
| A serious incident at a customer | Fail-closed defaults, kill switch, autonomy starts low, red-team suite in the release gate |
| Regulation moves | Rules are data in packs with versioning; evidence mapping is a table, not code |

---

## Sources

- [Sierra AI Alternatives in 2026](https://www.cekura.ai/blogs/sierra-ai-alternatives)
- [AI Customer Service Agents: Sierra, Decagon, Fin, Zendesk and Agentforce Compared](https://wetheflywheel.com/en/guides/ai-customer-service-agents/)
- [Best AI Customer Service Agents 2026: 25 Compared by Price](https://www.getmacha.com/blog/best-ai-customer-service-agents)
- [Bank chatbot platform Kasisto acquired by Backbase](https://www.americanbanker.com/news/backbase-acquires-ai-bank-chatbot-platform-kasisto)
- [The AI Orchestration Layer In Banking Is The New Battleground (Forrester)](https://www.forrester.com/blogs/the-ai-orchestration-layer-in-banking-is-the-new-battleground/)
- [The Enterprise Guide to MCP Gateways (Snowflake)](https://www.snowflake.com/en/blog/engineering/enterprise-mcp-gateway-ai-agent-governance/)
- [Best MCP gateways 2026 (Traefik)](https://traefik.io/compare/best-mcp-gateways-2026)
- [Announcing Agent Payments Protocol (AP2)](https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol)
- [AI Agent Interoperability Standards 2026: MCP, A2A](https://gravity.fast/blog/ai-agent-interoperability-standards-2026/)
- [Agentic AI in Customer Service: New GCC Data 2026](https://vyzr.ai/resources/blog/agentic-ai-in-customer-service-gcc)
- [Generative AI in Gulf Banking: From Pilots to Production](https://londongulfnexus.com/insight/genai-gulf-banking-2026)
- [EU AI Act Omnibus Agreement — Postponed High-Risk Deadlines (Gibson Dunn)](https://www.gibsondunn.com/eu-ai-act-omnibus-agreement)
- [Yes, August 2 Still Matters: transparency obligations remain](https://vlex.com/vid/yes-august-2-still-1131227875)
