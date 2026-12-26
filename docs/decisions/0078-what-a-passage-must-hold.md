# 0078 — What a passage must hold before it answers

Date: 2026-12-26. Work package: WP12, after its review. Replaces the first decision of [0076](0076-finding-a-passage.md).

**Context.** A passage answered when it held half of what the question said, by weight. "What does the platinum card cost?" was answered with the fee of the classic card, and 10 of 26 such questions of the review with something as wrong. On the other side "opening hours" and "can i bring my dog" found nothing.

**Decision: every part of a question has to be there.** A question is taken apart into

- the things it names. Each word that tells the thing apart is needed: "platinum" as much as "card". A figure that counts nothing is part of a name, as in "plan 20";
- what is asked of them. "How much" needs a passage that tells money, "how long" a span of time, "when" a day, an hour or a date, "how old" an age;
- words that only carry a question ("does it take", "possible"). They may be missing and only help to choose.

A passage that lacks a needed part scores below 0.5 and answers nothing, however well the rest fits. The fixed wording then says that no answer was found.

**Decision: together, and in its place.** The parts have to be in one paragraph, one item of a list or one row of a table, not one here and another there. The title and the headings above count for each. A list item keeps the sentence that leads the list in, a row its column names; both are part of what is quoted. Rows of a table that is longer than one passage are a passage each.

**Decision: whom it is for, and which one.** "The children's pool" is not the pool of a paragraph that says in its next sentence that children need an adult. A thing asked about as somebody's has to be said to be theirs ("children's pool", "pool for children", مسبح الأطفال), and a thing for somebody has to stand in one sentence with them. The words for people are a closed list. New, here and abroad, check-in and check-out are needed words like others. A heading that names two things, such as "Pool and gym", says neither of a paragraph that speaks of the other.

**Decision: a bound for one question.** Anybody may ask, so the cost is counted. A question is read up to 2,000 characters and 400 words, equal parts are one part, and more than 24 different needed parts are answered by no passage. For each part a word is looked up in an index of the source, and each place where it stands counts as one; above 3,000,000 places nothing is found by words. Up to 8 unknown words are compared with up to 200,000 words that begin and are as long as they, for a slip. Finding the places and adding up what they earn takes up to about three steps for each place, and the work gives way after every 33,000 steps, which is some 10 milliseconds.

**What the worst question costs: about 2 seconds of processor time**, in pieces, so that other questions are answered in between. It needs a tenant at its full quota (1,000,000 characters) whose lines are single words, synonyms of the tenant that make each word stand for fifteen others, and a question of 14 such words or more: 3,000,000 places and 9,000,000 steps. Where the tenant has no synonyms of its own the worst questions we could make cost 0.1 to 0.3 seconds. The bound is the same for every question; how often one caller may ask is for the limits before it. Before there was a bound, one question held a node for 12 seconds without a pause. Approved answers are compared by keys that are made once, and the guard before the documents (decision [0079](0079-what-may-go-to-documents.md)) reads a message in time that grows with its length alone.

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
| of the second review, not known here | before the changes it led to | 77 of 93 | 16 | 0 | 74 | 4 |
| | after | 74 of 93 | 19 | 0 | 74 | 2 |
| new, written after those changes | after | 29 of 37 | 7 | 1 | 19 | 0 |

The search was built with the first two groups at hand. The table gives them before and after the first review. The third was written afterwards and measured before anything was changed because of it: **about 8 of 10 is what to expect of new questions**, and wrong passages are rare and not impossible. The last two were measured once, and nothing was changed because of them. Three questions no longer find their answer: "can kids swim alone", because children and swimming do not stand side by side in the text, one about a child and its parent for the same reason, and one with "ride", which is no word for a shuttle any more. The two that are still told something wrong ask for delivery on a Sunday, where the passage names days for large goods only. In the last group the right document was told, but a passage beside the one that answers.

**Consequences and known limits.**

- A question in words that neither the documents nor a list hold finds nothing. That is meant: no answer is better than another thing's answer.
- A name is told apart by its words only, and people by a closed list of words.
- A paragraph under a heading of two things that speaks of one of them finds nothing for the other, also where it means both: under "Guarantee and repair", "Repairs take ten days. Damage by water is not covered." is not found for "is it covered by the guarantee?".
- The words are written for English and Arabic. Another language was not tried.
