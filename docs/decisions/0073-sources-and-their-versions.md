# 0073 — Sources and their versions

Date: 2026-12-26. Work package: WP12.

**Decision: one record names what is in use.** A source is one document in the store. It names the version answers are taken from (`active`), the one that waits for a person (`waiting`) and an address that was not read yet (`wanted`). It is written last and by compare-and-set, after the text of the version was laid down as a blob. So nothing half made is ever searched, two people cannot overwrite each other, and withdrawing, replacing and running out take effect with the next question on every node: each question reads the records, and only prepared text of a version, which never changes, is kept in memory.

- A version is named by a digest of its text and its terms: title, language, labels, expiry and origin. Text and terms change together and are approved together.
- Vectors come after a version is in use, by a job. The record names their collection only when all of them are there. There is one collection for each model and length of vector, so that vectors of two models are never compared. After a change of the model a source is found by its words until its vectors are made again.
- A model that refuses, fails or has no budget left keeps nothing from being used: words alone find it, and it is tried again within the hour.
- No model is called for a tenant in safe mode or stopped, or whose ceiling is L0: no question, no text of a document and nothing typed into **Try a question** goes to one. The vectors are made when that has passed.
- Whoever makes vectors notes it first. When the version was replaced or withdrawn meanwhile, or the node stopped half way, what was made is removed, by the same job or by the hourly sweep. The sweep removes texts no record names as well.

**Decision: all of it fits into a bundle.** A tenant may hold 200 sources with 1,000,000 characters together, and 500 answers with 300,000. The operator sets other limits. They are what the signed bundle of a tenant (decision [0062](0062-tenant-bundles.md)) can hold: text and answers in use are in it, and are there again after a restore. What waits for a person is not in it, and vectors are made again. A next version counts beside the one in use until it takes its place; the same text again does not. Limits are read and then written, so two changes at the same moment can go over one by a document. The number of parts left out as hidden travels in the bundle; the time a page was last known to be right does not, and a restored page carries the time of the restore.

**Decision: formats.** Text, Markdown, HTML, JSON and CSV are read, with a reader of our own and no new dependency. PDF and Word are refused by name. Reading them needs a large parser that would work on hostile files; that is work package WP12b. What reads a format is behind one function (`extract`), which gives blocks of text; nothing behind it knows of formats.

**Decision: an address is one page.** What a tenant names is read through the outbound guard (decision [0030](0030-outbound-guard-for-connectors.md)), at every refresh again. A private or plain address needs an entry of its own under the operator's `knowledge.outbound`: that a connector may reach a system, approved by two people, does not mean that one person may read it as a document. Redirects are refused and not followed, no link is followed, and the staff are told only that an address cannot be reached, whatever is behind it. A page that fails, or changed to something else, leaves the last good text in use with the date it was last known to be right.

**Consequences.** The search in memory is right for documents of the size a service desk has, not for an archive. A larger one needs an index in the store.
