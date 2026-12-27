# 0087 — How a model comes into service, and how it goes again

Date: 2026-12-27. Work package: WP13, part A.

**Decision: a route of the configuration is not in service by being there.** The deployment keeps an inventory of models. The gateway serves only with routes whose model is in it as `adopted` or `promoted`. When the inventory cannot be read, the call is refused and the engine goes on without a model.

| Stage | Serves | Who takes the step | What it needs |
|---|---|---|---|
| registered | nobody | one person | a model in service whose place it is to take |
| checked, or rejected | nobody | one person starts it, the sets decide | every loaded pack (0086) |
| shadow | nobody | two persons | the offline report |
| canary | a share of new conversations | two persons | enough shadow calls that did not fail |
| promoted | everybody | two persons | enough samples of it and of as many others, and no regression |
| rolled back | nobody | by itself, or one person | – |

**A model is its fingerprint**: provider, address, name, region, abilities and route id. After any change of it the route leads to another model, which begins at the beginning. Not in it are the credential, the price and the tasks. A name behind which the provider itself changes the model cannot be seen from here: use names with a date.

**A start without an inventory** is the one moment in which a model comes into service unexamined, and a store that lost its inventory looks like a new one. So it is refused, and the operator says once which it is: `MODEL_FIRST_START=adopt` takes the configured routes over, on record; `empty` begins with none in service. Where the ledger tells of models already, `adopt` is refused too: a model that was taken back would serve again. With `STORE=memory` nothing outlives the process, and the offline model is no model and is refused in production; both adopt without being asked, so that the defaults run. A copy of the whole store from before there was an inventory cannot be told from a new one: the setting is for one start and is then removed. Every later route is brought in. Where nothing in service is configured any more, an examined model may be promoted alone, by two persons.

**Reports** are signed with the key of the ledger and kept apart from the inventory. A step takes a report only when its signature holds, the inventory names it for this way into service, and it is about this fingerprint, the engine's instructions as they are, and every pack this node has loaded, by digest. The request that two persons decide on names the report. What was approved on another report is refused when it is carried out. A report holds counts, case names of packs and what the engine said to them; nothing of a tenant or a customer.

What is promoted stays in service when a pack or the key changes: taking every model away with a release of a pack would be an outage. A trial (shadow or canary) reaches only tenants whose every pack is one it was examined with.

**Where it is kept.** Under the platform's reserved scope: one document changed by compare-and-set, the reports, and counters. It is read again for each call, so that all nodes and a restarted one say the same. No part of it is kept in a process but which packs a report names.

**Shadow.** After the customer's answer was given, the same question goes to the new model: always without personal data, never more than four at once in a process, left out rather than queued. Its answer goes nowhere but into "the same decision or not", and at least `minAgreed` (0.7) of them must be the same before a canary. No tool runs. It is counted on the platform's account with a daily limit (`rollout.shadow.dailyTokens`, `dailyCost`), never on the tenant's.

**Canary.** The share is taken by a digest of rollout, tenant and session, so that a conversation has the same model on every node and in every turn, also after the promotion. A conversation that began before keeps its model. As many others are the control. Measures: calls that `failed`, that were `slow` or `empty` (neither text nor decision, or held back by the provider), turns that were `unplaced`, and wordings that were `ungrounded`. When a measure is worse than that of the control by more than its margin, from `minSamples` on, the node that counted it takes the model back first. The signed report and the ledger entry come after it, and when no report can be made the ledger entry and the log say so: the way back needs neither. Each measure needs `minSamples` of its own base, calls or turns. Below that nothing is concluded; a call that fails is served by the other model meanwhile.
Conversations it served then change their model once; this is meant.

**One tenant does not speak for all.** Samples are summed twice: all of them, and evenly, where each tenant gives at most its part of what is needed (`minTenants`, 3, or as many as the trial reaches where they are fewer: an installation with one tenant works as before). A step nearer to the customers is taken on the even sums. The way back is taken on either: one tenant for whom the model does worse is enough. Asking for others to confirm it would leave that tenant with the worse model while they are silent, and the price of a needless way back is another try. Where fewer tenants than that have traffic, a model does not advance. The operator then lowers `minTenants` and restarts: of all settings only this one holds for a trial under way, and only when it is lower than the number the trial began with. The signed report and the ledger entry of the step say so (`lowered`). What a tenant gave above its part before is not counted afterwards; samples from then on are.

**A trial that stands still** blocks every other one, and it can also reach nobody, because a pack changed. After seven days in one stage it is told in the log (`models.trial.standing`), once a day on each node, and shown in the console.

**When the report of a trial cannot be checked**, because the key is away, the trial rests for half a minute and the model in service answers. Which one that is follows from the inventory and not from that report. When the report does not verify at all, as with a temporary key after a restart, that is told once on each node (`models.trial.resting`): it does not pass by itself.

**A process that ends between the way back and its record.** The inventory entry keeps what was found (`untold`) until the ledger has it. The next start writes what is missing. When two nodes do so at once the record can be there twice; it is never missing for good. A start does not wait for a ledger that is away.

**Placement.** The lifecycle is in `evals` (layer 4), which may use `model-gateway` and `trust`. The gateway knows a port (`Rollout`) and nothing about stages. The steps of people are in `control-plane`. `server` puts them together.

**Known limits.** A shadow that refuses in words agrees with the model in service wherever neither decides anything: the offline sets catch such a model, the shadow does not. The part of each tenant is read and then added to, so that nodes that write at once can pass it by a few samples.

**Not covered.** Models for embeddings: they are changed with the vectors of the documents. The overlay of a tenant and its own rules: a report is about packs as they are signed.
