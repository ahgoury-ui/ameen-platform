# 0025 — The action pipeline: stages, receipts, refusals and request records

Date: 2026-12-25. Work package: WP06.

## Stages

`@ameen/action-gateway` implements the kernel's `ActionGatewayPort`. A request passes these stages in this order, and the first that stops it writes the one receipt of the request, in the kernel's shape for that stage:

| Stage | What is checked | Refusal codes |
|---|---|---|
| `resolution` | The request is a request; the call runs in the tenant's flow; the tenant is active; the action exists and its definition can be acted on | `validation_failed`, `tenant_missing`, `forbidden`, `not_found`, `unavailable` |
| `validation` | Arguments against the action's slots (0026) | `validation_failed` |
| `precondition` | Identified customer where a slot needs one; strategy level against the action's floor and ceiling and the tenant's ceiling; the request's record can be kept; the idempotency key is not in use for another request; policy answered | `unauthenticated`, `forbidden`, `unavailable`, `conflict` |
| `policy` | The decision, tightened by what the action itself requires | `policy_denied`; outcomes `step_up_required`, `escalated`, `awaiting_confirmation` |
| `confirmation` | The answer to a confirmation request (0027) | `confirmation_invalid`, `policy_denied`, `unauthenticated`, `unavailable`, `conflict`; outcome `declined` |
| `token` | An answer whose token matches nothing of this tenant | `confirmation_invalid`, `unavailable` |
| `binding` | Binding resolution and everything an executor can refuse without calling the system (0028, 0029, 0030) | `binding_missing`, `credential_missing`, `forbidden`, `residency_violation`, `unavailable`, `integrity_failed`, `validation_failed`, `conflict` |
| `execution` | The call itself | outcome `executed`, or `failed` with `timeout`, `unavailable`, `rate_limited`, `not_found`, `conflict`, `validation_failed`, `credential_missing`, `forbidden`, `internal` |

Choices:

- **The tenant comes from the flow.** The gateway needs the tenant itself (mode, residency, autonomy ceiling, status), and the port's inputs carry none. It reads `currentTenant()` and refuses a call outside `withTenant` with `tenant_missing`. A scope that was not minted by the kernel throws before anything else: there is no tenant to write a receipt for.
- **Every refusal returns `failed` with the code and its governed wording only** (`publicError`). The reason kept inside (`details.reason`) is never returned, stored in a receipt, or put in the request's record. A policy denial returns `denied` with the decision's reasons.
- **No decision is never an allow.** Policy that rejects, or answers with something that is not a decision, is a `precondition` refusal with `unavailable` and no policy block.
- **The action can ask for more than the decision, never less.** An `allow` becomes `confirm` when the action's `confirmation` is `always`, and for every write of risk `high` or `critical`. The receipt keeps the decision's version, time and reasons and gains the reason `action_requires_confirmation` or `high_risk_write`.
- **One set of checks for a request and for the answer to a confirmation.** Everything before policy (tenant, action, arguments, identity, ceilings) is `admit`, and the decision with what the action adds is `decideOn`, both in `admission.ts`; everything after is `runAuthorised`. `handleRequest` and the confirmation path call the same three, so a check added for one holds for the other (0027).
- **The agent's own ceiling is not checked here.** `mayInvoke` is called with the tenant's ceiling in both places. The agent's ceiling is the runtime's to apply (WP08), which knows the agent.
- **Mandates (L4) are not built.** The kernel's receipt has a place for them; nothing here issues or checks one.
- **`policyVersion` is copied** from the decision into every receipt that follows a decision, with its reasons and time. The receipt of an execution after a confirmation carries the version the customer was asked under, which is checked to be the one in force (0027).

## Receipts

- One receipt per ended call. An outcome always names it. A receipt that cannot be written (three attempts with the same body, which the ledger accepts once) makes the call reject with `unavailable`: there is no outcome without a record.
- The argument digest is of the canonical JSON of the arguments **as received**. Arguments that are not JSON get the digest of a fixed marker.
- `resultHash` is the digest of the mapped result **before masking**, as the kernel's contract says. A result with few possible values can be guessed from its digest; the ledger is the tenant's own record and is treated as such.
- **Record, then act, for writes.** Before a write is started the ledger entry `action.execution.started` is appended (request id, argument digest, target). If it cannot be appended the write is refused at the binding stage. A read is not announced: its receipt is written after it, and a read that ran but could not be recorded rejects, and is completed by the same request (below).

## One request, one execution

- Every new request gets a request id from the kernel's id generator (`req_…`), passed to policy as `requestId`.
- A record per idempotency key is kept in `actions.requests` (key-value, 7 days), written first with `ifVersion: 0`. States: `open`, `awaiting`, `executing`, `settled`. Each step is written over the version that was read, so of two holders of one request exactly one moves it to `executing`.
- The same key again: when the first ended and the request is the same (action, argument digest, customer, session, actor), the first outcome is returned and nothing runs. When the request differs, or the first has not ended, the answer is a `precondition` refusal with `conflict`.
- The record keeps the outcome as it was returned (so a result in it is masked) and, until the receipt is written, the receipt's body. A repeated request finds the body and writes it under the same id, which completes the record.
- The key sent to a system that takes one is `ameen-` plus a digest of tenant, request id and argument digest.

**Known limits.** A request that was moved to `executing` and whose process then died stays there until its record expires: the same key answers `conflict`, and a person has to look at the system. This errs to not doing a write twice. Storage that fails between two steps of an answer makes the call reject without a receipt; nothing has been executed at that point. A confirmation request cannot be replayed (its token is not stored), so the same key answers `conflict` while it waits.
