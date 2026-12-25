# 0029 — Executors, connectors, mapping, masking, retries and the circuit breaker

Date: 2026-12-25. Work package: WP06.

## Executors

Three kinds are built: `connector`, `pack` (a hook the composition root registers under the id a binding names) and `fixture`. An executor works in two steps, `prepare` and `run`: everything that can refuse without calling the system refuses in `prepare` and is a `binding` receipt; an `execution` receipt exists only when something was started. An executor that has only the kernel's `ActionExecutor` contract can be passed in and is wrapped.

Tool servers (`mcp`) came with WP11 as a kind of connector: [0066](0066-tool-servers.md).

## Connectors

| Kind | State |
|---|---|
| `rest` | Built. Operations are declared in the connector (`method`, `path` with `{name}` places, `access`, permitted headers, idempotency header). Path values are encoded into one segment each, query values into one parameter each; the host is the connector's alone; the built URL is read back. JSON answers only. An error answer is mapped to a code by its status and its body is never read into anything |
| `postgres` | Built on the optional package `pg` (already used by the store), behind a factory. Named statements in the connector; values are protocol parameters, never text; one statement, no `;` or comments; a read must begin with `select` or `with` and runs in a read-only transaction, wrapped in a row limit; every statement has a time limit. The connection address is the secret, taken apart here and passed through the outbound guard. The secret must name user, password, host and database; one that leaves any out is refused with `credential_missing`. The driver fills what it is not given from the `PG*` variables of the process and from a password file, which are the platform's own: the factory gives it host, port, user, password, database, TLS, encoding, negotiation, application name and time limits, clears the two it cannot give a neutral value for (`options`, `replication`), and refuses to connect if any is empty. A test sets those variables and reads what a listener is sent. Verify skips the test against a real PostgreSQL without `TEST_POSTGRES_URL`; the lead ran it in a container |
| `sqlserver` | **The connector logic is built, the driver is not.** The same code runs with a second dialect (`@p1` parameters, `TOP`, lock timeout) and is tested against a recording client. No permitted dependency speaks the protocol (TDS), and writing a TDS client was out of proportion. The kind is offered only when the composition root passes a client factory. A tenant that binds to it otherwise gets `binding_missing` |
| `csv` | Built. Read-only. Files are in `<root>/<tenant id>/`, the location is a relative name, links are followed and must stay inside. A view names a filter (which must have a value) and columns |
| `excel` | **The connector logic is built, the parser is not.** Same adapter as `csv` with a sheet name; reading `.xlsx` needs a ZIP and XML reader, and no permitted dependency provides one. Offered only when a reader is passed in |

**Decided by the lead (review round 1): SQL Server and Excel stay injected-only.** No driver and no parser is a dependency of this repository. Neither kind exists in a gateway unless the composition root passes a client factory (`connectors.sqlServer`) or a sheet reader (`connectors.excel`) of its own; without one, a binding to that kind is refused with `binding_missing`. `pg` as an optional dependency of this package is accepted.

From the porting reference came structure only (declared operations, named statements, views over files). No industry-specific resolver, name or data came across; such resolvers belong to packs.

## Run as the caller

A connector, or a binding, may say `runAs: 'caller'` with an `audience`. Then the call carries a credential obtained by exchanging the caller's token (`IdentityPort.exchangeCustomerToken`). It is refused at the binding stage with `credential_missing` when no principal is present, the principal has no token (a stored one never has), the principal is of another tenant, or it is neither the customer the action is for nor an external agent whose responsible person is that customer; also when the exchange fails or answers for another audience. **There is no fallback to the connector's own credential.** A connector may identify itself beside the caller only in a header of its own; if both would use `authorization` it refuses.

**Checked by the gateway, not left to each executor.** Running as the caller is something an executor or an adapter must say it can do: `runsAsCaller` on an executor, `carriesDelegated` on a connector adapter. Before an executor is asked, a binding with `runAs: 'caller'` is refused with `credential_missing` unless its executor says so; in the connector executor, a connector or binding that asks for the caller is refused the same way unless the adapter says so, before any token is exchanged. Today the connector executor and the REST adapter say so. The SQL adapters, the file adapters, pack hooks, and executors and adapters that are added later with only the kernel's contract do not, and so refuse without having to know about it.

**Other things asked of whatever carries a call out, in one place:** the region a binding names for its target and the region an executor reports are both held to the tenant's residency before anything runs; an adapter with only the kernel's contract is asked through `discover` what the operation is, and is not called for an operation it does not declare or for a write through a read.

## Mapping

`argumentMapping` and `resultMapping` are lists of rules `{ to, from | template | value }`. Pointers are RFC 6901, read own members only and cannot name `__proto__`, `constructor` or `prototype`. A template is literal text with `{{/pointer}}` places; it takes single values only and is not read again after filling. There is no code. A rule whose source is missing writes nothing. Encoding for the place a value ends up in is the connector's work. Without rules the arguments, or the answer, pass as they are.

## Masking

The action's `resultMasking` and the binding's `settings.resultMasking` both apply; a binding can hide more, never less. Paths are pointers into the **mapped** result, with `*` for every member or item.

**The invariant.** A value at a place that a rule names, in the system's answer or in the mapped result, never reaches anything the gateway returns or keeps, by any mapping. No rule moves what another rule or the mapping points at. A value is masked once. Every other value lands where the mapping says.

**How it is kept: hide first, remove last** (`mask.ts`). Masking has two steps. `mark` puts a stand-in (`Hidden`) in every place a rule names and removes nothing, so every other value stays where it was. `reveal` writes out what may be seen of each stand-in and only then takes away what was dropped, items of a list included. All places of a pass are found before any is written. Two rules on one value: the one that hides more decides (`drop`, then `redact`, `hash`, `partial`), in either order, and it is applied to the value itself, never to what another rule left of it.

**With a result mapping** the steps are: `mark` on the system's answer; the mapping, reading that marked answer; `mark` again on what was mapped; `reveal`. So:

- The mapping reads the answer as it was received. `/lines/2` is the third line whatever a rule drops before it.
- A stand-in is carried by the mapping as it is and stays hidden where it lands. A pointer into one finds nothing; a rule that would write into one fails the mapping; a template gets what may be seen of it, and is not made at all when the value is dropped.
- A value that is hidden already and is named again after the mapping is not masked a second time: it stays under the stronger of the two rules. A list copied whole loses the dropped item once; `partial` keeps the end of the value, not of a masked text; a digest is of the value, mapped or not. (Round 1 of this decision documented double hashing; that is gone.)
- A rule's path is tried on both sides. A path that happens to name something else in the system's answer hides that too: more, never less.
- The stand-in keeps its value in private fields. A copy of it made by any means but passing the object on is empty, and it prints as nothing.

**When a system names the field differently**, no rule matches its answer, and the first `mark` hides nothing. The rule then matches only what was mapped, and the mapping itself says where that place is filled from. A mapping that also reads that source (or something around it) into a place no rule covers is refused with `validation_failed` (`hidden.ts`): when a binding is proposed, against the binding's own rules, and when it is used, against the action's as well (`binding_missing`, before anything is fetched). A source that a rule also names in the answer is not refused: it is hidden there and stays so. A mapping that appends to a list (`/-`) is treated as writing to any position of it.

**Tested** by named cases and by a generated one (`tests/masking-property.test.ts`): 400 seeded cases of answers, rules of all four kinds (list positions, parents, wildcards, on the action and on the binding) and mappings (copies of values, lists and objects, templates with several pointers), each compared with what the rules alone say must come out, worked out by code that shares nothing with the gateway's.

What this cannot do: know that a field is sensitive when no rule names it or anything mapped from it. The digest in the receipt is of the mapped result before any masking.

`resultSchema` of an action is enforced since WP11, and a mapping can build each item of a list: [0067](0067-shape-of-a-result.md).

## Bounds

- **Time.** The action's `timeoutMs`, else 10 s, never over 60 s. The call is aborted, not left running.
- **Retries.** Only a read that the action declares `idempotent`, only after `timeout`, `unavailable` or `rate_limited`, twice at most, with a growing pause on the injected timer. A write is sent once.
- **How a write ends.** Refused by the system (a 4xx status, a constraint, a rate limit): `failed` with that code; it did not happen. Any other ending after the gateway started it (a timeout, a broken connection, a 5xx status, a redirect, an error of a hook) says nothing about whether it happened: `failed` with the code `outcome_unknown`, not retryable, worded "It is not known whether this was carried out. Check before you try again." The code is new in the kernel for this; `timeout` and `unavailable` say "try again", which for a write is the wrong advice. A redirect on a write is never followed. The precise cause is not in the receipt; for a read the specific code is kept.
- **A write that happened but whose answer cannot be used** is `executed` with `{ "omitted": "<reason>" }` as its result. Saying `failed` would invite doing it again. That is so once the system answered a write with a 2xx status, whatever came with it: a body that is not JSON, a body over the size bound (the guard and the transport say which status an answer they gave up on had), or a result that cannot be mapped.
- **Size.** What a connector reads of an answer, the mapped result before masking, and the result that leaves after masking (a digest can be longer than what it stands for): 256 KiB each. Over it, a read fails with `unavailable`; a write that was carried out is `executed` with `{ "omitted": "result_too_large" }`.
- **Circuit breaker.** Per tenant and connector, in the process: after five failures in a row (silence or breakage; a refusal by the system, a completed write and a redirect do not count: the system was there) the connector is refused at the binding stage for 30 s, then one call tries. It is not shared between nodes.
