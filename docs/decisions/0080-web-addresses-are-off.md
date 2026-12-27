# 0080 — Web addresses are off unless the operator switches them on

Date: 2026-12-26. Work package: WP12, after its fourth review.

**Changed by [0097](0097-documents-are-read-where-there-is-no-network.md):** they are on by default where documents are read without a network, and off everywhere else.

**Context.** Documents are read in the process that answers customers. Four reviews in a row found another document that was written to be slow and held up that process for seconds. Each was fixed and is held by a test, but nobody can show that there is no further one. A file is given by staff of a tenant who signed in. A page is written by whoever owns it, can change after it was looked at, and is read again without anybody asking.

**Decision.** `knowledge.addresses` in the operator's settings, `false` by default. Without it there is no fetcher: the API refuses an address with `addresses_off`, the caretaker asks for none, and the console offers files only. What came from an address before stays in use, shows its age and can be withdrawn or replaced by a file.

**Decision: a table is read row by row, and wide rows count as the work they are.** The names of its columns are made ready once for the table and not for every cell, empty fields cost nothing, and other work runs in between. A test holds the longest time in which nothing else could run.

**Consequences.** Refreshing pages by itself is not there in a default installation. It comes back as a default once foreign files are read in a process of their own with limits on time and memory and without a network (WP12b); that ends the whole class of fault for uploaded files as well.
