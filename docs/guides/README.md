# Guides

Work packages add task guides here for the behaviour they introduce.

- [Editions](editions.md): Cloud, Dedicated and Private: who hosts, where data lies, who holds the keys, what is tried and what is not. For whoever buys and whoever installs.
- [Kernel](kernel.md): errors, tenant scope, contracts, ports, crypto registry, configuration.
- [Trust](trust.md): ledger, receipts, checkpoints, offline verification of an export, consent, retention, data-subject requests.
- [Signing](signing.md): who signs, the port for a key service, keys with a time of validity, changing a signing key, what a verifier demands.
- [The key exchange at the edge](edge.md): the hybrid group, the script that asks an edge, and what each recipe offers.
- [Keys and sealed data](keys.md): what is sealed at rest, the wrapping key, where the keys of tenants are and what a backup holds, changing keys, the end of a tenant.
- [Store](store.md): adapters, PostgreSQL roles and row-level security, migrations, conformance suite, running the PostgreSQL tests.
- [Identity](identity.md): tenant resolution, API keys, token issuers and verification, roles and permissions, agent identity, customer token exchange.
- [Policy](policy.md): rule sets, operators and fields, how a decision is reached, limits, versions, maker–checker approvals, break-glass.
- [Model gateway](model-gateway.md): providers and routes, budgets, anonymisation, response cache, usage ledger, secret stores.
- [Action gateway](action-gateway.md): the pipeline and its receipts, arguments, confirmation, bindings and connectors and how they are approved, mapping and masking, the outbound guard, token exchange.
- [Packs](packs.md): the files of a pack, signing and keys, hooks, tenant overlays, evaluation sets.
- [Agent runtime](agent-runtime.md): turns and their statuses, strategies and ceilings, questions and confirmations, interrupted turns, kill switch and safe mode, audit records, limits.
- [Control plane and console](control-plane.md): signing in, roles, changes that need two people, bundles, erasing and restoring a tenant, the auditor, what is recorded.
- [Write a pack](write-a-pack.md): from ten sentences of customers to a signed pack that answers in the demo.
- [Write a connector](write-a-connector.md): when you need none, and one in code: refusing first, a write once, "not known", secrets, the contract it has to hold.
- [Write a channel](write-a-channel.md): what a channel may not decide, signatures, who somebody is, a yes, personal data, the conversation it has to pass.
- [Connect your own system](connect-systems.md): the wizard, OpenAPI documents, tool servers, the sandbox, approval, trying it in the demo.
- [Knowledge](knowledge.md): documents and pages, approved answers, who may see them, words that mean the same, embedding models, limits, trying it in the demo.
- [Server](server.md): starting it, settings, the public API, the widget, restarts, what to watch, demo tenants.
- [WhatsApp](whatsapp.md): trying it without an account, what a tenant needs later and what goes where, what customers and staff see, its limits, when nothing arrives.
- [Voice](voice.md): letting customers speak in the chat, what the operator and the tenant do for it, what customers have, limits, kinds of cost, what the law asks in general, when something does not work.
- [Telephone](telephone.md): trying a call without an account, what a tenant needs later, what callers have, limits, when something does not work.
- [Usage and plans](usage-and-plans.md): what is counted and as what, checking it from an exported ledger, plans as data, what happens at a limit, invoices and who sends them.
- [Self-serve trials](trials.md): trying it without an account, hosts, letters, limits and cost, what a trial can and cannot do, how it ends.
- [Deploy](deploy.md): the container image, one machine with Compose or systemd, the reader of documents, the key of a release, backup and restore.
- [Observability](observability.md): objectives, alerts, dashboards for Prometheus and Grafana; what to do when an alert comes is in the [runbooks](../runbooks/README.md).
- [Security](security.md): the threat model and the tests that hold each control, the risks that remain, the attacks in the release gate, card numbers, the scan for secrets, the review of the controls against abuse.
- [Preparing a penetration test](penetration-test.md): scope, set-up, accounts by role, what is out of bounds, known limits.
- [Security events](security-export.md): sending them to a tenant's own SIEM, their form, what never leaves.
- [Evidence](evidence.md): laws and standards beside the platform, signed packs for auditors, checking them offline.
- [Clouds](clouds.md): the modules for Google, AWS and Azure, the secrets there, updates, restores and removal, and what was never tried.
