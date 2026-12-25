# 0037 — Evaluation sets in packs, and what the gate says about them

Date: 2026-12-25. Work package: WP07.

- A set is a JSON Lines file, `evals/<id>.jsonl`; the manifest gives its kind, its threshold and, where one exists, a baseline. Kinds: `routing`, `grounding`, `slot_fill`, `multi_intent`.
- Loading a pack parses every case and checks that the agents, actions, slots and components it names exist. A set that names something that was renamed stops the load.
- **No evaluation is run yet.** There is no runtime to run one on. The stage "pack evaluations" of `npm run verify` loads the packs and reads their sets, prints `NOT RUN`, and the summary lists the evaluations as skipped. WP13 replaces that with a runner. (Since WP08 the sets are run and the stage fails below a baseline: decision 0046.)
- **A baseline is a result on the same cases.** A case that asks something else than it did where the result comes from is listed under `changed`, with what was changed. The loader refuses a baseline whose total is not the number of cases left.

The baselines come from the last full report of the old platform (21 July 2026):

| Set of the bank pack | Passed | Cases |
|---|---|---|
| routing-core | 34 | 34 |
| routing-variations | 32 | 36 |
| routing-adversarial | 22 | 25 |
| routing-negative | 12 | 12 |
| grounding | 15 | 17 |
| slot-fill | 5 | 5 |
| multi-intent | 10 | 10 |

- In these cases only names were replaced: of people, companies, places, cards, accounts and currencies, and the names this platform gives agents, actions, slots and components.
- **One case is changed: `grd-003`** ("what is my iban"). The answer had to contain the country code of the number. Here the number is masked to its last four digits, so it must contain those. It passed on the old platform, which makes the old result 16 of 18 with it and 15 of 17 without.
- **Several grounding cases do not give all that their action needs**, such as "transfer 500 to Omar", which names no account. The old platform took such values from its demonstration data. They were left as they ran. WP08 has to say how a turn that must first ask is judged; it should not change the queries.
- The two that failed were `grd-005` and `grd-006`.
- The generic and hospitality sets never had a result and have no baseline.
