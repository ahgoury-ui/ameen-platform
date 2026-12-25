# 0065 — What was seen is what is decided

Date: 2026-12-25. Work package: WP10.

**Context.** A console is used by people who look, are called away and press a button later. In between somebody else has changed what they looked at. And whoever approves decides on what a screen shows them.

**Decision.**

- **A `PUT` that replaces a record as a whole names the version that was seen** (channel, access, roles, agents, exchanges, model limits, tenants). Without it the request is invalid; with another one it is a conflict. A field that is optional and not given stays as it is: nobody is let back in by a request that does not mention it.
- **Forms begin with all that is there.** A form that nobody changed changes nothing when it is sent. A test sends every such form for every row. Actions on facts are there only when the facts are, and do nothing while a list is being read again.
- **Whoever decides sees all of it.** Every value that differs can be reached, however many there are; how many go and how many come is said first; both sides can be opened whole. Every action on a row shows the row, and what was read for it. For an emergency use the change is named in the form, so it is read and shown before the form can be sent. The names of members are escaped where a dot or a bracket is part of a name, so that two values are never shown as one.
- **Who reaches which endpoint is written down twice**: in the table of routes, and by hand in `tools/tests/admin-access.ts`. A test that takes its expectation from the table it tests finds nothing.
- **What came of a sign-in is remembered by the signed part of the token**, not by its text: an ES256 signature can be written in two ways.
- **A dialog that may bring a key does not go by accident**: not while the request is under way, and with the key on it only by its button. What there is to say is said inside the dialog, because the page behind it is silent while it is open.

**Consequences.** Scripts read before they write. Two people who change different fields of one record at the same time get a conflict, although their changes would fit together.
