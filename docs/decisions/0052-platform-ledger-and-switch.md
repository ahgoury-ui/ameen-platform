# 0052 — The platform's ledger and its switch live under a reserved tenant id

Date: 2026-12-25. Work package: WP09.

> Since WP10: the switch has an endpoint and a permission. See decision 0057 and 0063.

**Context.** The store keeps everything by tenant. The platform's own ledger (0010) and the switch for the whole deployment (0044) belong to no tenant.

**Decision.** They are kept under the id `ameen-platform`. It is refused as a tenant where hosts are resolved and where tenants are made, and the scope for it is made in one place, for callers that hold the platform scope outside every tenant's flow. No new table and no new method of the store is needed, and the ledger's verification works on it as on any other.

- **Damage.** `onIntegrityFailure` writes `trust.ledger.damaged` there and an error to the log. The server watches `unreportedRefusals()` and the counters of dropped and failed records every second; one that rose is an error in the log (`server.alert`).
- **The switch.** Each node reads it every second. A node that could not read it for 10 seconds treats the deployment as stopped. A change is recorded in the platform's ledger before it takes effect.
- Who may change the switch is decided by whoever calls `modules.mode.set`; there is no endpoint for it before the control plane (WP10).
