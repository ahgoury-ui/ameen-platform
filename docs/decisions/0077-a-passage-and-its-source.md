# 0077 — A passage and its source

Date: 2026-12-26. Work package: WP12. Changed twice after reviews of WP12: whole passages are told, and a model words and shortens none.

**Context.** The verifier of decision [0042](0042-grounding-verifier.md) sees to it that no value of an answer is invented. It does not see that a value is told of something else, nor that a claim names no source. The first form of this check compared a model's sentence with a passage word by word; a clause could be left out. The second let a model choose whole sentences and added those that belong to them, by lists of words that limit something. "Pets are welcome in the hotel. Dogs over 20 kg are refused." has no such word, and lost its second sentence.

**Decision.**

- What is told of a document is one passage, **whole**: at most 600 characters, with the title of the document, the headings above it, the sentence that leads a list in and the names of the columns.
- Where a model may word answers, it **chooses which** of the found passages that is, by its number, and nothing else it says is read. With one passage it is not asked. A number that is none of theirs is recorded (`runtime.answer.rejected`, `citation:unknown_source`) and the best passage is told.
- The document may say more: an exception in the next paragraph, a list that goes on. A paragraph that points back ("This does not apply to …", "Except …", ولا ينطبق …) stays in the passage of the one before it, and a short note under a list or a table goes with every piece of it. Where there is more under the same headings, below them, or in a part that begins like an exception, the answer says "The document says more on this."
- The fixed words around it say what it is: "This is what the document “…” says", and "If this does not answer your question, a member of staff can help you." It is not presented as the answer, because nobody checked that it is.
- Only what is told is cited, with the version and the time it was last known to be right.
- When nothing is found, the assistant says so and that a person can help.
- Text of a document is data. A passage that reads like an instruction is recorded, no model chooses from it, and from then on the turn counts as tainted (decision [0043](0043-guards.md)).

**What is promised.** Whatever a model replies, a passage of the cited version is told as it stands, with its title and headings. Tests hold that for replies of every kind and for every passage of the demo tenants.

**What is not.** That the passage answers the question: the search decides that (decision [0078](0078-what-a-passage-must-hold.md)), and a model may choose badly among what it found. That an exception is told which stands in another part of the document; then the customer is told that there is more, and not what. That the document is right: two people read it before it is used (decision [0074](0074-knowledge-needs-a-second-person.md)).

**Consequences.** An answer from documents reads like the document, also with a good model, and is longer than it might be. When in doubt more is told, never less.
