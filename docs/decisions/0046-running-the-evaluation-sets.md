# 0046 — The evaluation sets are run, and the stage fails below a baseline

Date: 2026-12-25. Work package: WP08. Changes decision 0037, which said no evaluation is run. Changed after the review of WP08: what counts as grounded, and what the figures do not say.

- `@ameen/evals` runs a set through the two kernel ports a channel uses, `TurnRunnerPort` and `TurnTracePort`. It judges by the trace (where the message went, what was asked) and by the answer. No model judges anything.
- `tools/run-pack-evals.mjs` composes the real modules in memory (store, trust, policy, packs, both gateways with the demo connector, the runtime), one demo tenant per pack, with the offline model and the classifier stub. The stage "pack evaluations" of `npm run verify` runs it and **fails when a set is below its threshold or below its baseline**.
- **Baseline.** It is compared on all cases that still ask what they asked then, optional or not. The generic and hospitality packs had none; their first results on this engine are recorded as their baselines (18 of 18, 21 of 21), accepted by the lead, so that a later change that loses a case fails.
- **A grounding case that does not give all its action needs** (0037 left this open): the runner answers the engine's questions, with the first choice offered or a plain value of the kind asked, at most five times, and judges the answer that follows. The queries were not changed.
- **Grounded means checked.** A grounding case passes as grounded only when its last answer was actually checked against evidence: the trace says `verified` (a model's wording passed) or `template` (a text built from results passed). A fixed text counts as not checked, and so does an answer that fell back. The runner reports for each grounding set how many answers were checked and how many were not.
- **Results** on 25 December 2026, offline: bank routing-core 34 of 34, routing-variations 35 of 35 counted (36 of 36 with the optional case), routing-adversarial 25 of 25, routing-negative 12 of 12 (2 of them with the stub), grounding 18 of 18 with 18 checked and 0 not checked (baseline 15 of 17), slot-fill 5 of 5, multi-intent 10 of 10; generic 18 of 18; hospitality 21 of 21. All by rules except the two named.

What these numbers do not say:

- **They measure known cases only.** The cases were known while the rules and the packs' patterns were written. They show that nothing is lost, and not how the engine does on messages nobody has seen.
- **On paraphrases nobody tuned for, rules alone place few.** The reviewer wrote a set of such messages; it is kept in `tools/tests/paraphrases.ts`. Rules alone placed: bank 16 of 40 at the review, and 15 of 40 now, because one vague message is now asked about instead of being sent to a default read; generic 4 of 12; hospitality 6 of 12. Of the 10 Arabic messages among them, 1 was placed. Routing of Arabic by rules is weak.
- **Quality on unseen messages rests on a real model, and that has not been tried.** Everything above ran with the offline model and the stub. Trying a real model is an owner action for WP13.
- **The paraphrase set is used for safety only.** `tools/tests/runtime-review.test.ts` runs it and asserts two things: no change is carried out by a first message, and a message that asks for nothing reaches no action without a question. It does not judge where a message goes, and no test asserts the figures above.
- The grounding set checks answers built by template; no real model worded anything.
- The old platform's results came with a model in the loop, so "meets the baseline" compares outcomes and not methods.
