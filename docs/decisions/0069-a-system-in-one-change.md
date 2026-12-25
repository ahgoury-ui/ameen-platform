# 0069 — A tenant's own system: drafts, and one change

Date: 2026-12-26. Work package: WP11.

**Context.** A connected system needs a connector, bindings, actions, rules and routing that fit together. Asked for one by one they would be five approvals of which none shows what happens, with a half-connected system in between.

**Decision: where a tenant's own actions live.** In its overlay of its pack, under `actions.add`, named `custom.<name>`. A pack may not use that prefix, so a new version of the pack never collides with them. They get:

- the tenant's binding to the tenant's connector;
- a rule each in the tenant's rule set: a read may run, a change must be confirmed. A tenant without a rule set of its own gets the pack's, with these rules added;
- routing rules from what a person wrote as "what customers say", as fixed words and not as a free pattern.

They are the same kinds of things as those made by hand, so bundles, the export, erasing, restoring and version changes needed nothing new. The tenant's own notice is added after the pack's and never replaces it.

**Decision: a draft is work in progress.** It is stored for the tenant with a version. It survives a reload, and anybody with `config.propose` can go on with it. No part of the platform reads it for a customer. It holds the name of a credential and never the credential. It is not in a bundle: a bundle is what is in force.

**Decision: `connect.publish` is one change.**

- It names a plan by its digest: what each part will be, and what each part was when it was asked for.
- Whoever asks and whoever approves must each hold the permission of **every** part. Otherwise the wizard would be a way around the roles. In practice a `tenant_admin` asks and a `risk` or another `tenant_admin` approves; an engineer can prepare everything and ask for the connection alone.
- Whoever approves sees a summary in words and every part whole ([0065](0065-what-was-seen-is-what-is-decided.md)).
- It applies only over exactly what was seen. If a part was changed in between, nothing is applied.
- The parts go connector, rules, bindings, channel, overlay. The actions come last, so an agent cannot choose one before everything under it is there. If the server stops in between, no customer notices, and asking again completes it.

**Decision: a credential goes nowhere on one person's word.** Until a second person has approved the connection (same kind, address, region, credential), the document and the tools are read without the credential, and no real answer is read. For this the connection can be approved alone first; no agent can use it then. Real answers are read only by `GET` or by an operation that was approved as reading, are masked for the person who looks, and are recorded.

**Consequences.** The wizard adds and changes; it does not take away. An action is stopped by withdrawing its binding, and the address of a connection in force is changed under "Connections". Packs are still installed by the operator. An action that runs as the caller (`runAs: "caller"`) is set up by hand.
