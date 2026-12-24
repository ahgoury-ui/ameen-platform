# 0019 — Built-in limits, and `requestId` on the policy request

Date: 2026-12-24. Work package: WP04.

Limits are part of the rule set, so they are versioned and approved with it. There are two kinds, both generic: a **ceiling** (the most one request may carry) and a **velocity** limit (the most requests, and optionally the highest total, per customer, per session or per tenant inside a moving period). Each names the actions it covers (`orders.*`, `*`) and optionally a currency or unit.

- **Limits only restrict.** They are evaluated only when the rules said `allow` or `confirm`, and turn that into the limit's effect (`deny`, or `escalate`). A request the rules already stopped is not counted and takes no place.
- **A limit that cannot be evaluated denies** (`limit_unevaluable`): no quantity in the request, a quantity that is not a decimal, another currency than the limit's, or a per-customer limit for a customer who is not identified.
- Ceilings are pure comparisons of exact decimals. All ceilings are checked before any velocity limit is touched.

## Velocity under concurrency

A velocity limit keeps a short log of entries `{ at, quantity, ref }` per limit and subject in the key-value store (`policy.velocity`, key: a digest of limit id and subject, so no customer id is a storage key), with a time-to-live a little longer than the period.

- A place is taken by **read, check, write with `ifVersion`**. If another request wrote in between, the write is a `conflict` and the whole step is done again on the new state, up to 32 times; after that the decision is `unavailable`. Two requests at once, on one node or on two, can therefore never both take the last place. Tests run twelve decisions at once over two nodes on the memory and SQLite stores and require exactly the allowed number.
- **All or nothing.** A request under several velocity limits takes its places one limit at a time; if a later one refuses, the places already taken are released.
- **The store does not answer: refuse.** Any storage failure while reserving is `unavailable`, which the gateway treats as a refusal. There is no "allow when the counter is down".
- A sliding log was chosen over the store's atomic `increment` because a counter per fixed window lets twice the limit through around the window's edge, and cannot hold a total in exact decimals.
- The check and the reservation are one step, so the engine **counts authorised attempts**, not completed executions: a request that is allowed and then fails downstream has used a place. Counting only successes would need the gateway to report back, and would let a burst through while results are pending.
- A per-tenant limit is one key that every request of the tenant writes; under heavy load its writers queue behind each other. It is meant for rare, heavy actions.

## `PolicyRequest.requestId` (kernel change)

One request is decided more than once: when it is proposed, and again when its confirmation arrives. Without a way to tell, a velocity limit would count it twice. The kernel's `PolicyRequest` gains an optional `requestId`, set by the action gateway and never by a model. A place is recorded under a digest of `[requestId, action id, arguments]`; a second decision with the same three finds the place already taken and does not take another. The arguments are in the digest so that a caller cannot reuse one id to pass different requests under one place. Without `requestId` every decision counts as a new request, which is the safe direction.

This is the only change to the kernel in WP04. It is additive; the type test in `packages/kernel/tests/contracts.types.test.ts` holds its shape.
