# 0078 — What a passage must hold before it answers

Date: 2026-12-26. Work package: WP12, after its review. Replaces the first decision of [0076](0076-finding-a-passage.md).

**Context.** A passage answered when it held half of what the question said, by weight. "What does the platinum card cost?" was answered with the fee of the classic card, and 10 of 26 such questions of the review with something as wrong. On the other side "opening hours" and "can i bring my dog" found nothing.

**Decision: every part of a question has to be there.** A question is taken apart into

- the things it names. Each word that tells the thing apart is needed: "platinum" as much as "card". A figure that counts nothing is part of a name, as in "plan 20";
- what is asked of them. "How much" needs a passage that tells money, "how long" a span of time, "when" a day, an hour or a date, "how old" an age;
- words that only carry a question ("does it take", "possible"). They may be missing and only help to choose.

A passage that lacks a needed part scores below 0.5 and answers nothing, however well the rest fits. The fixed wording then says that no answer was found.

**Decision: together, and in its place.** The parts have to be in one paragraph, one item of a list or one row of a table, not one here and another there. The title and the headings above count for each. A list item keeps the sentence that leads the list in, a row its column names; both are part of what is quoted. Rows of a table that is longer than one passage are a passage each.

**Decision: words that ask for the same.** Words are compared at a light stem. A word of six letters or more that no document holds, and that is one slip of a letter away from exactly one that a document holds, counts as that one. Only documents the caller may see count for this. A short general list ("cost", "price", "fee") is in the engine. A pack adds the words of its industry as `synonyms`, a tenant its own in its overlay, which a second person approves: **two words that are not the same make a wrong answer**, because a passage about the one then answers for the other.

**Decision: nearness alone.** A passage that lacks a part answers only when its vector is at least as near as the operator's `full` for that model. So `full` has to be measured with questions *beside* the documents ("platinum card" where there is only a classic one) and set above the nearest of them.

**Measured**, offline, on 26 December 2026. "Wrong" for a question with no answer means that a passage was told all the same.

| Questions | | Found | Nothing | Wrong | No answer there | Wrong passage told |
|---|---|---|---|---|---|---|
| of the review | before | 33 of 62 | 29 | 0 | 26 | 10 |
| | after | 62 of 62 | 0 | 0 | 26 | 0 |
| of the packs | before | 53 of 98 | 45 | 0 | 115 | 25 |
| | after | 97 of 98 | 1 | 0 | 115 | 2 |
| kept apart | before | 18 of 36 | 18 | 0 | 18 | 2 |
| | after | 28 of 36 | 8 | 0 | 18 | 0 |

The search was built with the first two groups at hand. The third was written afterwards and measured before anything was changed because of it: **28 of 36 is what to expect of new questions**, and wrong passages are rare and not impossible.

**Consequences and known limits.**

- A question in words that neither the documents nor a list hold finds nothing. That is meant: no answer is better than another thing's answer.
- A name is told apart by its words only. "When does the children's pool open?" is still told the hours of the pool where the passage about the pool also speaks of children. Two cases of the hospitality set keep this in view; they count towards no threshold.
- That a passage restricts what it says to somebody else in another sentence is not noticed.
- The words are written for English and Arabic. Another language was not tried.
