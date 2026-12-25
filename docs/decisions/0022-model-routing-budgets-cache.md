# 0022 — Model routing, budgets, usage and cache

Date: 2026-12-25. Work package: WP05.

> Since WP10: loosening budgets or routes needs a second person. See decision 0061.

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
- **A provider's own count is believed only up to the reservation.** The reservation is the most the call can have used, so a larger count is wrong, whatever its reason: input and output are each cut to their part of it. A report with a count that is negative, not whole, not a number, or missing where the other is there is of no use as a whole; then the full reservation is counted. In both cases the usage event has `anomaly` (`over_bound`, `malformed`) and the ledger a `model.usage_anomaly`. Without this, one answer could end a tenant's month, or make a record that cannot be read. A count that is too *low* cannot be noticed.
- Sums stop at the largest number that can be read back.
- Tokens and cost, by day and by month, in the time zone the operator set for the tenant. Cost is exact decimal text (`@ameen/policy`'s decimals); a route without a price is not used where cost is limited.
- Both periods are in one record, changed by compare-and-set. Within a process a tenant's changes queue; across nodes they are retried.
- **What stays reserved:** a time-out, a connection that broke, a stream the caller left, an answer without counts, and any failure of the network that does not say more. The provider may have charged for them. **Released:** 429, 5xx except 504, and 4xx except 408; what the last look or the outbound guard refused; a credential that could not be had; a caller that gave up before the request went out; and a connection that never came about. The outbound layer knows the last from the runtime's error code (refused, unknown host, no route, connect time-out, certificate not accepted), where every address that was tried has to have failed so. An unknown code counts as sent.
- A process that dies during a call leaves its reservation until the period ends. This errs towards spending less; there is no job that finds such reservations.
- The record cannot be read, is damaged or cannot be written: `unavailable`, and no call. A period that has ended is begun anew **before** its content is looked at, so damage lasts no longer than the period it is in. An operator ends it earlier by deleting the record (guide); there is no function for it, because it opens the budget again. If only the settling fails, the answer is given and the reservation stands (`health().settlementFailures`).

## The operator's word is the ceiling

`defaults`, or `tenants.<id>` in its place, is what a tenant has and the most it can have. It must name budgets or say `unlimited`. A tenant's settings are laid over it so that they only take away: routes are those on both lists, of two budgets or caps the lower holds, period by period, for tokens and cost each. `*` and `unlimited` from a tenant mean "all the operator allows". A tenant's list that has nothing in common with the operator's leaves no route. Where the operator wrote `*` or `unlimited`, there is no ceiling but the tenant's own.

What a tenant wrote is kept as written, and is laid over the ceiling at each call. A ceiling that is lowered later holds at once.

**The time zone is the operator's.** A tenant could otherwise begin a new day by changing it. When the operator changes it, a day can be cut short or drawn out once.

## Usage and audit

One event per attempt in the tenant's stream `model.usage`: task, route, provider, model, outcome, tokens, exact cost, time taken, cached, which routes came before and why. No text of the call or the answer. Trace values that look like personal data are left out. A usage event that cannot be written does not take the answer away; it is counted.

Every refusal is a `model.refused` entry in the tenant's ledger, or in the platform's when there is no tenant. A caller that gives up is not a refusal. If the entry cannot be written the refusal stands and is counted.

`ModelUsage.cost.amount` is a whole number of minor units, rounded up, as the kernel defines it. For sums use the usage ledger.

## Response cache

Off unless the operator lists tasks in `cache.tasks` and the settings that hold for the tenant say `cache: true`. The cache is under the ceiling too: with `cache: false` in `defaults` or `tenants.<id>` a tenant cannot switch it on; where the operator says `true` or nothing, the tenant decides. Never for calls with tools. The key is a SHA-256 of the tenant, the route, the provider's address and version, and the whole anonymised call; the value is the anonymised answer. Two customers who ask the same with different personal values share an entry, and each gets their own values back. An answer in which personal data is found outside the placeholders is not kept. For tenants without anonymisation a call or answer in which personal data is found is not kept.

## Output caps

The smallest of: the request, the tenant's cap for the task, the tenant's cap, the route, the gateway. The cap in bytes is measured on what the caller gets. A stream is ended there and the provider's connection closed; the answer has `finishReason: 'length'`.

## Limits

- **A region is what the configuration says it is.** Nothing checks where a provider really processes data.
- A cache hit costs nothing against the budget.
- Names in free text are not found (0023), so they can stand in a cached answer. It is only ever given to the same tenant, for the same anonymised question.
- The input part of a reservation counts bytes. A provider that adds long instructions of its own for tools can truly count more than that; the excess shows as `over_bound`.
- A provider that leaves out the output count is charged the whole reservation, and each such call writes one `model.usage_anomaly` entry to the ledger. Behind a busy route that is many entries; the provider's adapter or server should be corrected.
- A connection that breaks while the answer is read counts as sent, whatever the error is called, so its reservation stays.

## Left open

- Tenant settings are changed by one person with `models.manage`. Whether budgets and routes need a second person belongs to WP10, which can register a kind (decision 0020).
- A tenant's residency and privacy are read from the tenant snapshot of the running flow, as everywhere.
- Reading the routing file and choosing it from `PlatformConfig` belongs to the server (WP09). `offlineGatewayConfig()` is what `MODEL_PROVIDER=mock` stands for.
