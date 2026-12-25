# 0068 — What an import proposes, and what a person decides

Date: 2026-12-26. Work package: WP11.

**Context.** An OpenAPI document or a list of tools is written by somebody else. It may be careless or hostile, and it cannot say what is personal or what a mistake costs.

**Decision: the document is read and never obeyed.**

- JSON only, OpenAPI 3.x, at most 2 million characters, with bounds on operations, fields and depth. YAML needs a parser we do not have; the guide says how to convert.
- References lead only to places in the same document. Nothing else is fetched. Patterns are not run; examples and defaults are not used.
- The addresses in the document are shown for a person to choose from and are never contacted because of it.
- A document by address is fetched through the outbound guard, without a credential, and without following a redirect. A tenant cannot widen what the operator allows. All refusals about an address read the same, so that the answers do not show which hosts exist behind the platform.
- An operation that cannot be called safely as described is left out, with the reason.

**Decision: what it proposes errs to the careful side, and nothing is used until a person says so.**

- **Fields.** Only a name that is known to be plain (a status, a count, a date) is not called personal. Everything else is. Account and card numbers, phone numbers and e-mail addresses are proposed masked. Secrets are left out; they cannot be asked for in a chat.
- **Reading or changing.** The method and the words must agree. A `GET` that is called "cancel" is unclear, and unclear counts as a change. A `POST` stays a change until a person says that it only reads. For a tool there is no method, so it is a change unless a person says otherwise.
- **Risk.** A change is never `low`; one that cancels, deletes or moves money is proposed `high`. A person may go below the proposal for a change, but not below `medium`.
- **Who the customer is.** An input that looks like it names a customer is filled with the verified customer or left out. It cannot be asked for. A person cannot override that in the wizard.
- **A read without a verified customer** is possible only when a person declares that the answer is the same for everybody, and then nothing in it may be personal.
- **What comes through is a list of what was chosen.** Each chosen field is one value; a field that the system adds later stays out ([0067](0067-shape-of-a-result.md)).
- **The second person sees** each place where somebody went below a proposal.

**Consequences.** Names decide, in English. A system with names in another language gets more fields called personal and more operations called changes than needed; a person corrects it. A plain-looking name that holds something personal (`status: "Sara is ill"`) is not found out: that is why every operation has to be looked at, and why real answers can be looked at before anything is in force.
