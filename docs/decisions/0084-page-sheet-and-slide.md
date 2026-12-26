# 0084 — A passage says on which page, sheet or slide it stands

Date: 2026-12-26. Work package: WP12b, part 1.

**Context.** "It says so in the terms" is little help when the terms have forty pages. A wrong page is worse than none.

**Decision.** A passage may carry a `place`: `{ kind: 'page' | 'sheet' | 'slide', number, to?, name? }`. The contract is in the kernel (`DocumentPlace`), because the citation of an answer carries it. The console shows it to the approver and in the search, the widget behind the title of the source.

- It is made by the reader and cut along with the text. A passage has the pages of everything that is said in it, the sentence before a list and the note under it included: "page 3–4".
- A paragraph that goes on over the end of a page has both. One that only is short and stands on the next page begins a passage of its own, so that its page is right.
- A passage never goes from one sheet or slide to the next, and none stands under a heading of another.
- The number is that of the page in the file, from 1, as every viewer counts, and not one printed on it.
- **Word has no place.** Where its pages end is decided by each program that shows it. Its headings say where a text stands.
- The place belongs to the version. It is in the digest of the version, in the bundle, and changes only with a version that somebody approved. When only the page of a passage changed, the change shows its text as unchanged and its new page.

**Decision: room for a reading with a certainty.** Text that OCR reads out of a picture is a guess. It will be another optional member of a passage beside `place`, taken from the reader only through `passageIn`, which refuses members it does not know: until part 2 adds it, no reader can claim it.
