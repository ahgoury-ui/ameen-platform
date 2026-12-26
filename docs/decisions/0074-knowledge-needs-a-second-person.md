# 0074 — What of knowledge needs a second person

Date: 2026-12-26. Work package: WP12.

**Context.** Text that is in use is told to customers in the tenant's name. A page can change without anybody of the tenant having looked.

**Decision.**

- Using a text needs two people (`knowledge.source.use`): the first version, the next one, and the same text for other people or for longer. Whoever decides sees the whole text, in pages: first what is new or changed and what goes, then what stays. It is compared by its content and not by its place, so one paragraph put in is one difference. They also see that something hidden was left out. The change names the version, so what was seen is what is used (decision [0065](0065-what-was-seen-is-what-is-decided.md)).
- An approved answer needs two people (`knowledge.answer.use`).
- Taking a source or an answer away needs one person and works at once. Nobody should have to wait to stop a wrong answer.
- **Every change of a page waits for a person.** There is no choice to use it at once, for no source and for no kind of change. There was one, with rules for which wording may change unseen; the review found "Pets are welcome" becoming "We prohibit pets" with nobody looking, and no list of words tells every change of meaning. Only the same text, letter for letter, needs nobody: then the time renews at which it was last known to be right. A stored or imported source that still carries the old choice is read as one without it.
- A bundle is approved as a whole, and its knowledge is shown like a change of each source: by its name, with all text that comes, all that goes and all that stays, its terms, and the hints on hidden text. What is the same on both sides is named only.
- None of this may be done with an emergency grant.

**An approved answer** is given only to a question it was approved for, word for word. Only spelling, punctuation and politeness are set aside. "Can I" and "can I not", two products and two amounts differ in a word and so never meet. It is given in its language, to callers who have its labels, until it runs out, and only while each source it rests on is in use in the version it was written from. Two that fit equally well are no answer. A question that the packs place at an action is refused, when it is asked for and again when it is carried out: a fixed text must not stand in for what only a system knows.

**Hidden text** is left out and counted when a page is read: what a browser does not show, by `hidden`, `aria-hidden`, a closed dialog, a template, a style in the tag, signs of no width and changes of direction. What cannot be read with certainty counts as hidden. A closed `<details>` is read, because the reader can open it. The page's own `<style>` is read for rules on a tag, a class, a name or several of these on one element, also within `@media`. A sheet that is linked is not fetched, a rule that depends on the place of an element is not worked out, and where a rule hides only by what stands behind the text (white letters, a variable) nobody can tell. Those are counted, and whoever approves is told that hidden text may be among the passages. A page can also set the colour of its letters in one place and what is behind them in another. Each style is judged as if the page were white; where a page sets a ground that is not pale and sets letters or ground anywhere without the other, that is counted as well, and so are a rule for the first line or letter and an attribute that is longer than what is read of one (10,000 characters). Not noticed: sizes that shrink from one element to the next.

**Consequences.** Another wording of a question needs a line of its own; up to 20 belong to one answer. A question that a pattern of the pack takes for an action cannot have a fixed answer, even where one would be right.
