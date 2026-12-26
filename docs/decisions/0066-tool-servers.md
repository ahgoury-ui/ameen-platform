# 0066 — Tool servers

Date: 2026-12-26. Work package: WP11. Carries out what [0029](0029-executors-connectors-mapping-and-masking.md) left open.

**Context.** A tool server (MCP) describes its own tools, can change them at any time, and may ask things of its caller. All of that is the word of somebody else.

**Decision.** A tool server is a kind of connector. A binding to one says `kind: "mcp"`, and behind that runs the executor of all connectors: permission, regions, masks, receipts, the circuit breaker and the outbound guard are those of every other system. It speaks Streamable HTTP, in the versions 2025-11-25, 2025-06-18 and 2025-03-26, and stops when a server wants another one.

- **The list of approved tools is in the connector**, as `settings.tools`: for each name `access` (`read` or `write`, set by a person), `digest`, and `idempotencyArgument` where the tool takes such a key. It changes only by maker and checker. A tool that is not on it is refused.
- **A tool that changed is another tool.** The digest covers the whole definition, words and hints included. Every call opens a session, reads the list and compares, before the action counts as started. A difference refuses with `tool_changed` until the connection was approved again.
- **Nothing a server says decides anything.** Its hints (`readOnlyHint` and the like) do not make a read. Its descriptions are shown to staff as text; they are in no action, no prompt and no record of a turn. Its error texts are not repeated.
- **Nothing is offered to a server.** No sampling, roots or questions to a person. A request from the server is answered with "method not found" (a `ping` is answered), four times at most in one answer. Notifications are dropped.
- **An answer that does not end** is read until the answer to the one request is there. After that the connection is closed. Size and time are bounded in any case.
- **The session id** is kept in memory for one call and is in no log, error or record.
- **A result is data.** Structured content is taken first, then the text. A text that starts as JSON must be one whole JSON value, at most 64 deep ([0023](0023-anonymisation.md)). Pictures, sound and links are named and not passed on.
- **A write that fails** in the tool (`isError`) or without an answer has an unknown outcome and is not repeated. Only an error of the protocol that says the call was never begun counts as not carried out.

**Consequences.** Each call costs four or five requests to the server. We chose that over a list kept in memory, which could be old at the moment that counts. A server that changes the wording of a tool stops that tool; that is intended, and somebody has to approve it again. Not built: stdio servers, OAuth discovery by the server's metadata, resources, prompts, and picking up a stream that was cut off. Serving our own actions as a tool server is a different matter and is not here.
