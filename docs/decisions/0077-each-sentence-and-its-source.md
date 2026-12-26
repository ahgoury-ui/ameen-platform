# 0077 — Each sentence and its source

Date: 2026-12-26. Work package: WP12. Changed after the review of WP12: a model chooses sentences and words none.

**Context.** The verifier of decision [0042](0042-grounding-verifier.md) sees to it that no value of an answer is invented. It does not see that a value is told of something else, nor that a claim names no source. The first form of this check compared the words of a model's sentence with those of a passage, in their order. The review bent sentences that it let through: a clause left out, a unit gone, a negation in the sentence before.

**Decision.**

- Without a model in the wording, the best passage is quoted as it stands and cited.
- With one, the model **chooses**: it names sentences, and for each the number of a passage. Each has to be a whole sentence of that passage. Only spelling is set aside: capitals, vowel marks, the forms of digits and of quotation marks, the full stop. What is sent is the passage's own sentence and not the model's copy. No model judges another.
- One sentence that names no source, a source that was not found, or is not in its source, and nothing of the model is sent. The refusal is recorded (`runtime.answer.rejected`, reason `citation:…`) and the passage is quoted instead.
- A chosen sentence goes out **with what it belongs together with**: its neighbour, unless both plainly stand alone, and any sentence of the passage that shares a word with it. An English sentence stands alone when it has three words of its own and none that points elsewhere or limits something (it, this, only, except, not, if, …). An Arabic one never counts as standing alone, because a pronoun there is part of a word.
- The headings above a passage are said before it when they name something the text does not, or when they say no, as "What the warranty does not cover" does.
- Only what an answer rests on is cited, with the version and the time it was last known to be right.
- When nothing supports an answer, the assistant says that it found none and that a person can help.
- Text of a document is data. A passage that reads like an instruction is recorded, no model chooses from it, and from then on the turn counts as tainted (decision [0043](0043-guards.md)).

**What is promised.** Every sentence told from a document stands in the cited version word for word. A test bends every sentence of all documents of the demo tenants, in both languages, at every word, figure, sign and clause; none passes.

**What is not.** That the chosen sentences answer the question: the search decides that (decision [0078](0078-what-a-passage-must-hold.md)), and a model may choose badly among what it found. That a limit is told which stands in another passage, or in the same one in words that share nothing with the sentence and with a sentence that stands alone between them. That the document is right: two people read it before it is used (decision [0074](0074-knowledge-needs-a-second-person.md)).

**Consequences.** An answer from documents reads like the document, also with a good model. Often most of the passage is sent, because its sentences share words. A model's own wording would need a check that this platform does not have.
