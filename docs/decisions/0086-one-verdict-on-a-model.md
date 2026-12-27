# 0086 — One verdict on a model, by the packs it is to serve

Date: 2026-12-27. Work package: WP13, part A.

**Context.** Every pack had evaluation sets, run by a tool of the repository. Nothing said "this model may serve", and an average over languages hid a model that cannot read Arabic.

**Decision.** `runPack` (`@ameen/evals`) runs every set of a pack against one engine and gives one verdict, which names every case that failed.

- The threshold of a set is in `pack.json` and signed with the pack. It is held **in each language** of the set by itself. Of a set about retrieval, one wrong passage is too many.
- A model that is examined to take the place of another is also held against that one, on the same cases and by language. Of 30 cases one may go the other way: a real model does not answer the same way twice.
- A pack passes only when the model took part in a case. Sets that rules answer alone say nothing about a model; each pack therefore has a set `routing-open`, which only a model settles.
- **Every language a pack says it serves is examined by itself.** The gate refuses a pack that has not, for each of its locales, a set marked `needsModel` with at least 8 counted cases in that language and a threshold of 0.5 or more. A case of such a set that something other than the model settled fails the set. Before this rule a model that read no Arabic passed all three packs: the only Arabic cases that needed a model stood in sets whose thresholds (0.12, 0.05 and 0.04) are what the rules reach without one. The language of a case is what its `locale` says; only for Arabic is it checked that at least half of the letters are Arabic. A language that the manifest of a pack does not name needs no cases, and nothing is then said about it. `npm run evals`, and so `npm run verify`, fails for a pack that would let any model pass.
- The verdict holds no time and no random name: the same engine gives the same one.
- A model is asked through the real engine and the real model gateway, with **one route and no other**, so that no better model answers in its place (`onlyRoute`).

**What the offline run proves.** Offline the keyword stub stands where a model would. It counts shared words, and for Arabic it is given a short word list (`tools/lib/arabic-stub.mjs`) written with the cases of `routing-open` at hand. **It proves that the gate works; it proves nothing about any model**, and nothing about how well Arabic is understood. That is known only once a real model has been examined. The cases are not taken from `tools/tests/paraphrases.ts`, which stays a set nobody tunes for; five English ones that had been were replaced.

**The set `routing-arabic` has been looked at.** The first run with a real model (2026-12-27, `gpt-5.4-mini`) reached 12 of 31, 10 of 20 and 13 of 24 there. Its failed cases were read, and the engine and the packs were changed for what they showed (0095). It is therefore no longer a set nobody has tuned for: a better number there says that those cases work, and not how well Arabic is understood. For that, read the paraphrases. The case `open-06` of the bank asked "step by step please", which says nothing of what is wanted; it now asks as a new customer, for the same area. Two Arabic cases of the hotel, a wish for the manager and a forgotten coat, are settled by rules since 0095 and moved to the test of those rules; two others for the same agent, which only a model settles, took their place.

**Decision: one engine for the repository and the deployment.** `createExaminationWorld` in `server` puts a pack into a platform of its own in memory. `npm run evals` and the examination of a model in a deployment are both this. It has no tenant, no customer, no connector and no store of the deployment.

**Cost.** An examination asks a few hundred short questions for each pack, twice when a model in service is compared. It is not charged to a tenant and has no budget of its own; it ends with the sets.
