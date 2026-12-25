# 0051 — Writers take turns at a ledger, and each tenant has its own line of refusal records

Date: 2026-12-25. Work package: WP09. Changes `@ameen/trust` and `@ameen/identity`. Settles what 0011 and 0015 left for the server.

**Turns.** The store lets one of several appends at the end of a ledger win; the others link again and retry. Between two busy nodes the winner is always ready first, and a writer could lose every attempt.

- After 2 lost attempts a writer announces itself beside the ledger, by a key in the store that ends by itself after 5 seconds. A writer that wins looks for an announcement every 8 appends and lets the other go first, for a limited time.
- The announcement orders writers. It is no lock: what keeps the chain whole is still the store's check of the position. A lost or ignored announcement costs time and nothing else.
- A platform log can offer the same through the optional `PlatformEventLog.turn`.

**Lines.** Records of refused sign-ins are written after the answer. One line served all tenants, so a tenant whose ledger did not answer held up the records of all others. Now each tenant has a line (at most 32 open, 256 waiting in each; tenants beyond that share one), and the platform has its own.
