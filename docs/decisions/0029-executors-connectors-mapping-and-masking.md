# 0029 — Executors, connectors, mapping, masking, retries and the circuit breaker

Date: 2026-12-25. Work package: WP06.

## Executors

Three kinds are built: `connector`, `pack` (a hook the composition root registers under the id a binding names) and `fixture`. An executor works in two steps, `prepare` and `run`: everything that can refuse without calling the system refuses in `prepare` and is a `binding` receipt; an `execution` receipt exists only when something was started. An executor that has only the kernel's `ActionExecutor` contract can be passed in and is wrapped.

**Not built: `mcp`.** Tool servers are WP11. A binding of that kind refuses with `binding_missing` unless an executor for it is passed in.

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

**Every rule names a place in the result as it was received.** All places are found first, every new value is worked out from what was there, and only then is anything written or removed, items of a list from its end. So one rule never moves what another points at, in whatever order they are written and whether they come from the action or the binding. Two rules on one place: the one that hides more decides (`drop`, then `redact`, `hash`, `partial`).

**Masking holds however the result is mapped.** Two things together, because neither is enough alone:

1. With a result mapping, the rules are applied to the system's answer before it is mapped, and again to the mapped result. A rule of the mapping that reads `/customer/card` into a note reads the masked value, or nothing when the rule drops. A path that happens to match something else in the system's answer hides that too: more, never less. A value under both is masked twice; for `hash` the digest is then of the first digest.
2. A system may name the field differently, so that no rule matches its answer. Then the mapping itself says where a masked place is filled from, and a mapping that also reads that source (or something around it) into a place no rule covers is refused with `validation_failed`: when a binding is proposed, against the binding's own rules, and when it is used, against the action's as well (`binding_missing`, before anything is fetched).

What this cannot do: know that a field is sensitive when no rule names it or anything mapped from it. The digest in the receipt is of the mapped result before any masking. Strategies: `drop`, `redact`, `partial` (last characters; a value too short to hide is redacted), `hash`. Rules that cannot be read refuse the request before anything is fetched. The unmasked result exists between the executor and the mask; it is not returned, stored, or put in a receipt, a ledger entry or an error.

`resultSchema` of an action is **not enforced**.

## Bounds

- **Time.** The action's `timeoutMs`, else 10 s, never over 60 s. The call is aborted, not left running.
- **Retries.** Only a read that the action declares `idempotent`, only after `timeout`, `unavailable` or `rate_limited`, twice at most, with a growing pause on the injected timer. A write is sent once.
- **How a write ends.** Refused by the system (a 4xx status, a constraint, a rate limit): `failed` with that code; it did not happen. Any other ending after the gateway started it (a timeout, a broken connection, a 5xx status, a redirect, an error of a hook) says nothing about whether it happened: `failed` with the code `outcome_unknown`, not retryable, worded "It is not known whether this was carried out. Check before you try again." The code is new in the kernel for this; `timeout` and `unavailable` say "try again", which for a write is the wrong advice. A redirect on a write is never followed. The precise cause is not in the receipt; for a read the specific code is kept.
- **A write that happened but whose answer cannot be used** is `executed` with `{ "omitted": "<reason>" }` as its result. Saying `failed` would invite doing it again. That is so once the system answered a write with a 2xx status, whatever came with it: a body that is not JSON, a body over the size bound (the guard and the transport say which status an answer they gave up on had), or a result that cannot be mapped.
- **Size.** The mapped result, and what a connector reads of an answer: 256 KiB.
- **Circuit breaker.** Per tenant and connector, in the process: after five failures in a row (silence or breakage; a refusal by the system, a completed write and a redirect do not count: the system was there) the connector is refused at the binding stage for 30 s, then one call tries. It is not shared between nodes.
