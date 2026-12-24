# 0022 — Model routing, budgets, usage and cache

Date: 2026-12-25. Work package: WP05.

## Which routes

Task class → tiers in order → routes of the tier in the order of the configuration. Left out, for good: routes not on the tenant's list, routes in a region the tenant's residency does not allow, routes that cannot do what the call needs. **A region that is not configured is not allowed** for a tenant that restricts residency. Retries and fallbacks only walk what is left; nothing adds a route later.

- Nothing left: `residency_violation` when a route the tenant allows was refused for its region, `policy_denied` when none is on the tenant's list, otherwise `unavailable`.
- **After a part of a stream was given to the caller there is no other attempt.** Two halves of different answers are not an answer.
- Embeddings fall back only to routes with the same model name as the first: vectors of different models cannot be compared.
- Pauses between attempts double, are spread by an injected random number, and follow `Retry-After` unless it is longer than `maxBackoffMs`; then the next route is tried.
- A credential that cannot be had takes the call to the next *permitted* route, and is recorded (`model.credential_missing`).

## Budgets

"Exhaustion falls back, then refuses" means: before each attempt the most it can use is reserved. If that does not fit in what is left of the day or the month, the next permitted route is tried, which may be cheaper; when none fits, `budget_exhausted`.

- **The most it can use:** the bytes of the call plus a margin per message (a token is at least one byte), and the output cap. After the attempt the reservation is replaced by the counts of the provider. A call can therefore be refused although its real use would have fitted; a budget is never passed because calls ran at the same time.
- Tokens and cost, by day and by month, in the tenant's time zone. Cost is exact decimal text (`@ameen/policy`'s decimals); a route without a price is not used where cost is limited.
- Both periods are in one record, changed by compare-and-set. Within a process a tenant's changes queue; across nodes they are retried.
- **What stays reserved:** a time-out, a broken connection, a stream the caller left, an answer without counts. The provider may have charged for them. Released: refusals by status code, and everything that failed before sending.
- A process that dies during a call leaves its reservation until the period ends. This errs towards spending less; there is no job that finds such reservations.
- The record cannot be read, is damaged or cannot be written: `unavailable`, and no call. If only the settling fails, the answer is given and the reservation stands (`health().settlementFailures`).
- A tenant without settings has the operator's `defaults`. Those must name budgets or say `unlimited`.

## Usage and audit

One event per attempt in the tenant's stream `model.usage`: task, route, provider, model, outcome, tokens, exact cost, time taken, cached, which routes came before and why. No text of the call or the answer. Trace values that look like personal data are left out. A usage event that cannot be written does not take the answer away; it is counted.

Every refusal is a `model.refused` entry in the tenant's ledger, or in the platform's when there is no tenant. A caller that gives up is not a refusal. If the entry cannot be written the refusal stands and is counted.

`ModelUsage.cost.amount` is a whole number of minor units, rounded up, as the kernel defines it. For sums use the usage ledger.

## Response cache

Off unless the operator lists tasks and the tenant's settings say `cache: true`. Never for calls with tools. The key is a SHA-256 of the tenant, the route, the provider's address and version, and the whole anonymised call; the value is the anonymised answer. Two customers who ask the same with different personal values share an entry, and each gets their own values back. An answer in which personal data is found outside the placeholders is not kept. For tenants without anonymisation a call or answer in which personal data is found is not kept.

## Output caps

The smallest of: the request, the tenant's cap for the task, the tenant's cap, the route, the gateway. The cap in bytes is measured on what the caller gets. A stream is ended there and the provider's connection closed; the answer has `finishReason: 'length'`.

## Left open

- Tenant settings are changed by one person with `models.manage`. Whether budgets and routes need a second person belongs to WP10, which can register a kind (decision 0020).
- A tenant's residency and privacy are read from the tenant snapshot of the running flow, as everywhere.
- Reading the routing file and choosing it from `PlatformConfig` belongs to the server (WP09). `offlineGatewayConfig()` is what `MODEL_PROVIDER=mock` stands for.
