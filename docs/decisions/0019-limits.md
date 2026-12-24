# 0019 — Built-in limits, and `requestId` on the policy request

Date: 2026-12-24. Work package: WP04.

Limits are part of the rule set, so they are versioned and approved with it. There are two kinds, both generic: a **ceiling** (the most one request may carry) and a **velocity** limit (the most requests, and optionally the highest total, per customer, per session or per tenant inside a moving period). Each names the actions it covers (`orders.*`, `*`) and optionally a currency or unit.

- **Limits only restrict.** They are evaluated only when the rules said `allow` or `confirm`, and turn that into the limit's effect (`deny`, or `escalate`). A request the rules already stopped is not counted and takes no place.
- **A limit that cannot be evaluated denies** (`limit_unevaluable`): no quantity in the request, a quantity that is not a decimal, another currency than the limit's, or a per-customer limit for a customer who is not identified.
- Ceilings are pure comparisons of exact decimals. Every limit is evaluated, ceilings and velocity alike (see "Changes after review round 1").

## Velocity under concurrency

A velocity limit keeps a short log of entries `{ at, quantity, ref }` per limit and subject in the key-value store (`policy.velocity`, key: a digest of limit id and subject, so no customer id is a storage key), with a time-to-live a little longer than the period.

- A place is taken by **read, check, write with `ifVersion`**. If another request wrote in between, the write is a `conflict` and the whole step is done again on the new state, up to 32 times; after that the decision is `unavailable`. Two requests at once, on one node or on two, can therefore never both take the last place. Tests run twelve decisions at once over two nodes on the memory and SQLite stores and require exactly the allowed number.
- **All or nothing.** A request under several velocity limits takes its places one limit at a time; if a later one refuses, the places already taken are released.
- **The store does not answer: refuse.** Any storage failure while reserving is `unavailable`, which the gateway treats as a refusal. There is no "allow when the counter is down".
- A sliding log was chosen over the store's atomic `increment` because a counter per fixed window lets twice the limit through around the window's edge, and cannot hold a total in exact decimals.
- The check and the reservation are one step, so the engine **counts authorised attempts**, not completed executions: a request that is allowed and then fails downstream has used a place. Counting only successes would need the gateway to report back, and would let a burst through while results are pending.
- A per-tenant limit is one key that every request of the tenant writes; under heavy load its writers queue behind each other. It is meant for rare, heavy actions.

## `PolicyRequest.requestId` (kernel change)

One request is decided more than once: when it is proposed, and again when its confirmation arrives. Without a way to tell, a velocity limit would count it twice. The kernel's `PolicyRequest` gains an optional `requestId`, set by the action gateway and never by a model. A place is recorded under a digest of `[requestId, action id, arguments]` and, since review round 1, who asked (below); a second decision with the same finds the place already taken and does not take another. The arguments are in the digest so that a caller cannot reuse one id to pass different requests under one place. Without `requestId` every decision counts as a new request, which is the safe direction.

This was the only change to the kernel in WP04 until review round 1 added `Principal.responsible` (decision 0020). It is additive; the type test in `packages/kernel/tests/contracts.types.test.ts` holds its shape.

## Changes after review round 1

- **All limits are evaluated and the most restrictive stands.** Before, evaluation stopped at the first group that was exceeded: of two exceeded limits in the order escalate, deny the result was `escalate`, and an exceeded escalating ceiling hid a velocity limit that could not be evaluated. Now every ceiling and every velocity limit is looked at; the decision takes the most restrictive effect of all that were hit, and a limit that cannot be evaluated denies whatever else was hit. When some limit already refuses, velocity limits are looked at without taking a place (a refused request still uses none).
- **A counter that cannot be read refuses.** A stored log that is not a list of well-formed entries is `unavailable`; before, garbage counted as an empty log and turned a deny into an allow.
- **Entries always carry what a later limit may need:** the amount and the currency of the request, whether or not the limit has a total today. Before, a limit without `maxTotal` stored no amounts, so a new rule-set version that added `maxTotal: 1000` under the same limit id saw three entries worth nothing and allowed another 1000 straight after 3 × 1000. **Rule for the transition:** a total over a period that holds an entry without an amount (written before this change, or by a request that carried none), or in another currency than the limit's, **cannot be evaluated and denies** (`limit_unevaluable`) until those entries have left the period. The same limit id keeps its counter across versions; a limit that is to start from empty gets a new id.
- **`requestId`: who and what, not the id alone.** The place is recorded under a digest of the request id, the action, the arguments **and the customer id, the session and the actor**. Before, a per-tenant limit counted different customers who shared an id as one request. What remains, and is the gateway's duty (**WP06 acceptance**): the same id with the same arguments from the same caller is counted once however often it is decided, so the gateway must make ids unique per request and must prevent the request from being executed more than once under one id; the engine cannot see executions.
- **Compare-and-set retries, measured.** Of 60 simultaneous requests under one per-tenant limit with room for all, 28 were refused as `unavailable` after 32 attempts each (review probe, memory store). It fails closed: none passed uncounted. A per-tenant velocity limit is therefore for rare actions, as said above; a counter that holds heavy concurrent traffic needs an atomic operation in the store port, which is not in this work package.

## Changes after review round 2

- **A quantity below zero cannot be counted, by any limit.** For a ceiling it was already unevaluable. For a velocity limit without a total it was stored, and a total added by a later version then added it: one request of −100 000 made room for any number of later ones. Now a request whose quantity is negative is `limit_unevaluable` (deny) under every limit that covers its action, with a total or without, and takes no place. A negative entry found in a counter all the same makes that counter's total unevaluable until it has left the period. What a negative amount means (a refund, a reversal) is for the action to say with its own slot and its own action id; a limit counts what goes out.
- **A total in one unit is not evaluated over entries in another** (this was so; a test now holds it, the earlier one did not exercise it).
- **Known consequence of the count key:** a request's place is found again only by the same request id, caller, session, action and arguments. A confirmation that arrives under another session or another actor than the proposal is a different request to a velocity limit and is counted a second time. That errs to the restricting side. The gateway (WP06) should decide a confirmation under the session and actor of the request it confirms.
