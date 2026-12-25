# 0029 — Executors, connectors, mapping, masking, retries and the circuit breaker

Date: 2026-12-25. Work package: WP06.

## Executors

Three kinds are built: `connector`, `pack` (a hook the composition root registers under the id a binding names) and `fixture`. An executor works in two steps, `prepare` and `run`: everything that can refuse without calling the system refuses in `prepare` and is a `binding` receipt; an `execution` receipt exists only when something was started. An executor that has only the kernel's `ActionExecutor` contract can be passed in and is wrapped.

**Not built: `mcp`.** Tool servers are WP11. A binding of that kind refuses with `binding_missing` unless an executor for it is passed in.

## Connectors

| Kind | State |
|---|---|
| `rest` | Built. Operations are declared in the connector (`method`, `path` with `{name}` places, `access`, permitted headers, idempotency header). Path values are encoded into one segment each, query values into one parameter each; the host is the connector's alone; the built URL is read back. JSON answers only. An error answer is mapped to a code by its status and its body is never read into anything |
| `postgres` | Built on the optional package `pg` (already used by the store), behind a factory. Named statements in the connector; values are protocol parameters, never text; one statement, no `;` or comments; a read must begin with `select` or `with` and runs in a read-only transaction, wrapped in a row limit; every statement has a time limit. The connection address is the secret, taken apart here and passed through the outbound guard. **Not run against a real PostgreSQL in this work package's verify** (the test skips without `TEST_POSTGRES_URL`) |
| `sqlserver` | **The connector logic is built, the driver is not.** The same code runs with a second dialect (`@p1` parameters, `TOP`, lock timeout) and is tested against a recording client. No permitted dependency speaks the protocol (TDS), and writing a TDS client was out of proportion. The kind is offered only when the composition root passes a client factory. A tenant that binds to it otherwise gets `binding_missing` |
| `csv` | Built. Read-only. Files are in `<root>/<tenant id>/`, the location is a relative name, links are followed and must stay inside. A view names a filter (which must have a value) and columns |
| `excel` | **The connector logic is built, the parser is not.** Same adapter as `csv` with a sheet name; reading `.xlsx` needs a ZIP and XML reader, and no permitted dependency provides one. Offered only when a reader is passed in |

**Question for the lead:** SQL Server needs a driver (`tedious`, or `mssql` on top of it) and Excel a parser (`exceljs`, `xlsx`). Each is a new runtime dependency and needs a decision record. Until then both are honest stubs: declared, refused, and ready for a driver behind the existing seams.

From the porting reference came structure only (declared operations, named statements, views over files). No industry-specific resolver, name or data came across; such resolvers belong to packs.

## Run as the caller

A connector, or a binding, may say `runAs: 'caller'` with an `audience`. Then the call carries a credential obtained by exchanging the caller's token (`IdentityPort.exchangeCustomerToken`). It is refused at the binding stage with `credential_missing` when no principal is present, the principal has no token (a stored one never has), the principal is of another tenant, or it is neither the customer the action is for nor an external agent whose responsible person is that customer; also when the exchange fails or answers for another audience. **There is no fallback to the connector's own credential.** A connector may identify itself beside the caller only in a header of its own; if both would use `authorization` it refuses.

## Mapping

`argumentMapping` and `resultMapping` are lists of rules `{ to, from | template | value }`. Pointers are RFC 6901, read own members only and cannot name `__proto__`, `constructor` or `prototype`. A template is literal text with `{{/pointer}}` places; it takes single values only and is not read again after filling. There is no code. A rule whose source is missing writes nothing. Encoding for the place a value ends up in is the connector's work. Without rules the arguments, or the answer, pass as they are.

## Masking

The action's `resultMasking` and the binding's `settings.resultMasking` both apply; a binding can hide more, never less. Paths are pointers into the **mapped** result, with `*` for every member or item. Strategies: `drop`, `redact`, `partial` (last characters; a value too short to hide is redacted), `hash`. Rules that cannot be read refuse the request before anything is fetched. The unmasked result exists between the executor and the mask; it is not returned, stored, or put in a receipt, a ledger entry or an error.

`resultSchema` of an action is **not enforced**.

## Bounds

- **Time.** The action's `timeoutMs`, else 10 s, never over 60 s. The call is aborted, not left running.
- **Retries.** Only a read that the action declares `idempotent`, only after `timeout`, `unavailable` or `rate_limited`, twice at most, with a growing pause on the injected timer. A write is sent once. A failed write is reported as not retryable: it may have happened.
- **A write that happened but whose answer cannot be used** (too large, not mappable) is `executed` with `{ "omitted": "<reason>" }` as its result. Saying `failed` would invite doing it again.
- **Size.** The mapped result, and what a connector reads of an answer: 256 KiB.
- **Circuit breaker.** Per tenant and connector, in the process: after five failures in a row (silence or breakage; a refusal by the system does not count) the connector is refused at the binding stage for 30 s, then one call tries. It is not shared between nodes.
