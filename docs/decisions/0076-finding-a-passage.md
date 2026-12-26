# 0076 — Finding a passage, and what the offline model is worth

Date: 2026-12-26. Work package: WP12.

**Decision: a score says how much of the question a passage covers.** By words it is the share of what the question is about that the passage holds, where rare words count more, and a word that no document holds counts as much as the rarest. So a question the documents do not answer stays low, however good the best passage is among bad ones. From 0.5 on something is answered. Words are compared at their stem, Arabic ones without article, joined particles, endings and spelling variants.

**Decision: nearness of vectors counts only when it was measured.** What a nearness means differs from model to model. The operator sets for a model from where it is worth nothing and from where everything (`knowledge.nearness`). Without that, vectors only decide between passages that fit equally well and let nothing in.

**Decision: a set about retrieval in each pack.** Kind `retrieval`: invented documents in English and Arabic, and questions in their words, in other words, and without an answer. A question counts when the best passage answers it and is sure enough to be told, or when nothing is told because there is nothing. One wrong passage that would be told fails the set, however many are right.

The first results, offline:

| Pack | Passed | In the words of a document | In other words | No answer there | Wrong passage told | Offline vectors alone |
|---|---|---|---|---|---|---|
| bank | 24 of 32 | 12 of 13 | 3 of 10 | 9 of 9 | 0 | 7 of 23 |
| generic | 22 of 31 | 13 of 14 | 1 of 9 | 8 of 8 | 0 | 9 of 23 |
| hospitality | 21 of 30 | 12 of 12 | 1 of 10 | 8 of 8 | 0 | 4 of 22 |

The vectors of the offline model are made from letters and know no meaning. So offline, words carry everything: a question in other words is mostly answered with "I found no answer", and hardly ever wrongly. A real embedding model should help there; how much was not measured, because the tests reach none.

**Decision: documents and actions.** Rules and patterns of the packs come first. Where they leave open which action is meant, a question goes to the documents before the customer is asked back, unless it is about what is the customer's own. All other evaluation sets run beside these documents and are at their baselines.

**Consequences.** Asked of the whole engine, 10 of 23 (bank), 12 of 23 (generic) and 8 of 22 (hospitality) of the questions with an answer are answered from the right document. Most of the others are taken by a pattern of the pack for one of its actions: "What does a replacement for a lost card cost?" goes to the one for lost cards. That is work on the patterns. `npm run evals` prints these questions.
