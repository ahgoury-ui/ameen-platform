# 0061 — Which changes need a second person

Date: 2026-12-25. Work package: WP10. Answers 0013 (consent) and 0022 (budgets and routes).

**Rule.** A second person decides where one mistake, or one person acting badly, changes what the assistant may do for customers, who people are, or what is lost for good. One person is enough where a change only takes away, takes effect only after someone else's decision, or must not wait.

| Change | People | Why |
|---|---|---|
| Rule set in force; binding; connector; overlay | two | decides what is done in a tenant's systems |
| The very first rule set of a tenant | one (`policy.approve`) | without one nothing is allowed; refused as soon as there was one |
| Issuer, host name | two | 0058 |
| **Consent text in force** | two: `privacy.manage` asks, `config.approve` decides | everyone who agreed before is asked again |
| **Retention** | two, always, and within what the packs ask | what is removed does not come back; keeping longer is a decision too |
| **Queues in which people answer** | two: `tenant.manage` asks, `privacy.manage` decides | the first one begins the keeping of what customers write, and the change says so ([0123](0123-a-person-takes-over.md)) |
| **Models: routes and budgets, loosened** | two: `models.manage` asks, `config.approve` decides | costs money, or sends data by another route |
| **Models, only tightened** | one | takes away; waiting would cost more |
| Bundle | two; each holds what every changed part needs | 0062 |
| Revoking a binding, a connector, a key | one | takes away |
| API keys, roles, agents, exchanges, channel settings | one | nobody gives more than they hold, nobody changes their own roles, and an agent's action still passes policy and binding |
| Kill switch | one | must not wait (0057) |

Whether a change of model settings tightens is computed, not stated by whoever asks: `models.settings.preview` compares both.

**Every kind names what it replaces.** It is applied only over that; if something else is in force by then, the change fails and is asked for again. So an approval cannot be used later for a situation nobody looked at.

**Break-glass** is admitted for rule sets only, as before (0020).

**What the second person sees.** `GET /changes/:id` gives the content that would come into force beside the one in force, read from the stores by the digest in the change. A second person who sees only an id approves nothing in particular.

**Consequences.** Roles take effect by one person's decision. One administrator can therefore give a second account to an accomplice, as 0020 says of every such scheme. The ledger shows it, and an organisation that needs more keeps roles in its identity provider.
