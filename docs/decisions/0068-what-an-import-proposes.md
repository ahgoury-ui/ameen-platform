# 0068 — What an import proposes, and what a person decides

Date: 2026-12-26. Work package: WP11.

**Context.** An OpenAPI document or a list of tools is written by somebody else. It may be careless or hostile, and it cannot say what is personal or what a mistake costs.

**Decision: the document is read and never obeyed.**

- JSON only, OpenAPI 3.x, at most 2 million characters, with bounds on operations, fields and depth, and one budget for the work of reading: how much a document makes us do depends on its size and not on how often it refers to itself. YAML needs a parser we do not have; the guide says how to convert.
- References lead only to places in the same document. Nothing else is fetched. Patterns are not run; examples and defaults are not used.
- The addresses in the document are shown for a person to choose from and are never contacted because of it.
- A document by address is fetched through the outbound guard, without a credential, and without following a redirect. A tenant cannot widen what the operator allows. All refusals about an address read the same, so that the answers do not show which hosts exist behind the platform.
- An operation that cannot be called safely as described is left out, with the reason.

**Decision: what it proposes errs to the careful side, and nothing is used until a person says so.**

- **Fields, inputs, and who the customer is**: [0071](0071-what-a-name-tells.md).
- **Reading or changing.** The method and the words must agree. A `GET` that is called "cancel" is unclear, and unclear counts as a change. It is also not tried on the real system before it was approved, whatever a person says about it. A `POST` stays a change until a person says that it only reads. For a tool there is no method, so it is a change unless a person says otherwise.
- **Risk.** A change is never `low`; one that cancels, deletes or moves money is proposed `high`. A person may go below the proposal for a change, but not below `medium`.
- **A read without a verified customer** is possible only when a person declares that the answer is the same for everybody, and then nothing in it may be personal.
- **What comes through is a list of what was chosen.** Each chosen field is one value; a field that the system adds later stays out ([0067](0067-shape-of-a-result.md)).
- **Headers, query values and fields that change the method or the address** (`X-HTTP-Method-Override`, `X-Original-URL`, `_method`) are left out by the import and refused by the gateway, also in a connection written by hand. When this list grows, an operation of a connection in force that declares such a header goes out of use (`operation_header_refused`, and `findings` in `GET /connectors`); the other operations of that connection keep working.
- **The words of the document go no further than its reader.** Choices of an input are offered in a chat only when each is a short plain token; otherwise the customer writes the value.
- **A name can be any name.** `constructor` or `__proto__` as an operation or a field is renamed or left out by name; it breaks nothing.
- **The second person sees** each place where somebody went below a proposal.

**Consequences.** Names decide, in English. A system with names in another language gets more fields called personal and more operations called changes than needed; a person corrects it. A plain-looking name that holds something personal (`status: "Sara is ill"`) is not found out: that is why every operation has to be looked at, and why real answers can be looked at before anything is in force.
