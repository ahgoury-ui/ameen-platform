# 0075 — Whose labels count in a search

Date: 2026-12-26. Work package: WP12.

**Context.** A source or an answer may be for some callers only. The runtime asked with no labels at all.

**Decision.**

- A caller's labels come from the verified token and from nowhere else: an issuer names the claim (`labelClaim`) and says which value of it is which label (`labelMap`). A value that is not in the map counts for nothing, so an identity provider cannot open documents by a name it gives. Setting the map is a change of the issuer and needs two people.
- They count only when the customer speaks in person. An agent, a member of staff or somebody on behalf of a customer finds what everybody finds.
- A caller needs one of the labels of a source. No label means everybody.
- Labels are applied before anything is searched. Sources that a caller may not see are not opened, not counted for the weight of a word, not among the vectors that are compared, and do not change what is said when nothing is found. A caller without the label gets, word for word, the answer of a tenant that has no such source.

**Consequences.** Everybody on the staff who may read the configuration may read all sources in the console, whatever their labels: labels are for callers. Labels belong to a version, so changing them needs a second person.
