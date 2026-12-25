# 0037 — Evaluation sets in packs, and what the gate says about them

Date: 2026-12-25. Work package: WP07.

- A set is a JSON Lines file, `evals/<id>.jsonl`; the manifest gives its kind, its threshold and, where one exists, a baseline. Kinds: `routing`, `grounding`, `slot_fill`, `multi_intent`.
- Loading a pack parses every case and checks that the agents, actions, slots and components it names exist. A set that names something that was renamed stops the load.
- **No evaluation is run yet.** There is no runtime to run one on. The stage "pack evaluations" of `npm run verify` loads the packs and reads their sets, prints `NOT RUN`, and the summary lists the evaluations as skipped. WP13 replaces that with a runner.
- **Baselines** are the last figures of the old platform's report on the sets the bank sets were made from: core 34 of 34, variations 32 of 36, adversarial 22 of 25, negative 12 of 12, grounding 16 of 18, slot filling 5 of 5, several intents 10 of 10. The names in the queries, and all five slot cases, are new, so the figures are for orientation. The generic and hospitality sets never had a result and have no baseline.
