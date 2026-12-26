# 0077 — Each sentence and its source

Date: 2026-12-26. Work package: WP12.

**Context.** The verifier of decision [0042](0042-grounding-verifier.md) sees to it that no value of an answer is invented. It does not see that a value is told of something else, nor that a claim names no source.

**Decision.**

- Without a model in the wording, the best passage is quoted as it stands and cited.
- With one, the model gives sentences, and for each the number of a passage. A sentence without a source, with a source that was not found, or that its source does not support, is not sent. The refusal is recorded (`runtime.answer.rejected`, reason `citation:…`) and the passage is quoted instead.
- A sentence is supported when one sentence of its passage says every word of it in the same order, with every figure, condition and "not" and with none added or passed over. No model judges another.
- Only what an answer rests on is cited, with the version and the time it was last known to be right.
- When nothing supports an answer, the assistant says that it found none and that a person can help.
- Text of a document is data. A passage that reads like an instruction is recorded, no model words an answer from it, and from then on the turn counts as tainted (decision [0043](0043-guards.md)).

**Consequences.** Many a true rewording is refused as well, and the customer reads the passage itself. Hidden text is left out when a page is read: comments, scripts, `hidden`, `aria-hidden`, inline styles that hide, signs of no width and changes of direction. What a style sheet hides by a rule is not known; two people read the text before it is used.
