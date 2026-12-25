# 0050 — Sessions and request limits are kept in the store

Date: 2026-12-25. Work package: WP09.

- **Session ids are made by the server** (`POST /v1/disclosure`): `s_` and 32 random bytes. A session belongs to the principal that opened it and lives 24 hours. An id of somebody else and an id that never was get the same `not_found`; the first is also recorded. For somebody who has not signed in, the id is all there is: whoever has it, has the conversation. The widget keeps it in memory only.
- **Signing in starts a new session.** A conversation of somebody unknown does not become one of a customer.
- **Limits per customer and per tenant** are counters in the store, per minute, so they hold for all nodes together. The customer is counted first, so that requests one customer has too many of are not taken from the others. The keys are digests.
- **Failed sign-ins**: 30 in ten minutes per address and tenant; then that address waits. This bounds how many refusal records an address can cause (left open in 0015). Requests under way at once are not counted against each other, so the limit can be passed by as many as arrive together.
- **In front of the store** stands a gate in memory, per address and node, with at most 20 000 addresses. Addresses that ask for unknown hosts have a lower limit of 60 a minute.
- A limit that is reached is recorded once per limit and minute by the node that notices, not once per request.
- A tenant may set its limits lower than the deployment's, not higher.

## Changed after the review of WP09

- **The limit on failed sign-ins answers only attempts that fail.** Many customers can share one address, and one of them must not lock out the rest. Over the limit a token is still checked: a valid one is served, a failing one gets 429 instead of 401 and writes no further record. Requests without a token are not touched.
- **What checking costs past the limit is bounded.** At most four tokens per address and tenant are checked at once on a node, and together with those that wait they take at most a quarter of the tenant's places (below); more get 503 with `retryable`. So one address cannot fill its tenant's share with bad tokens when checks are slow. So a flood of bad tokens can still slow, and at worst turn away for a moment, signed-in customers of the same address at the same tenant, but nobody else.
- **Each tenant has a share of the requests a node works on at once**: 250 of 1000 by default. Over it that tenant gets 503 with `retryable`, and the others go on. Four tenants together can still fill a node; an operator with many tenants sets the share lower.
- The widget asks the site for a new token once when it gets 429 with a token, as it does with 401: an expired token looks the same to it.
