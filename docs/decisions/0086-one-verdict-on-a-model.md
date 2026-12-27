# 0086 — One verdict on a model, by the packs it is to serve

Date: 2026-12-27. Work package: WP13, part A.

**Context.** Every pack had evaluation sets, run by a tool of the repository. Nothing said "this model may serve", and an average over languages hid a model that cannot read Arabic.

**Decision.** `runPack` (`@ameen/evals`) runs every set of a pack against one engine and gives one verdict, which names every case that failed.

- The threshold of a set is in `pack.json` and signed with the pack. It is held **in each language** of the set by itself. Of a set about retrieval, one wrong passage is too many.
- A model that is examined to take the place of another is also held against that one, on the same cases and by language. Of 30 cases one may go the other way: a real model does not answer the same way twice.
- A pack passes only when the model took part in a case. Sets that rules answer alone say nothing about a model; each pack therefore has a set `routing-open`, which only a model settles.
- The verdict holds no time and no random name: the same engine gives the same one.
- A model is asked through the real engine and the real model gateway, with **one route and no other**, so that no better model answers in its place (`onlyRoute`).

**Decision: one engine for the repository and the deployment.** `createExaminationWorld` in `server` puts a pack into a platform of its own in memory. `npm run evals` and the examination of a model in a deployment are both this. It has no tenant, no customer, no connector and no store of the deployment.

**Cost.** An examination asks a few hundred short questions for each pack, twice when a model in service is compared. It is not charged to a tenant and has no budget of its own; it ends with the sets.
