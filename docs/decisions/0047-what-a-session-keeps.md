# 0047 — What a session keeps, for how long, and consent

Date: 2026-12-25. Work package: WP08.

- **Kept with a session**: the dialogue state (0041), the last turns' ids, and for each turn its answer for redelivery. The key is a digest of the session id and the customer id, so a session id that another customer presents opens nothing.
- **How long**: the shorter of 24 hours and the pack's retention for `memory`. The store removes it; nothing is kept past it.
- **Not kept**: the conversation's text as history. A turn's record holds the request and results while the turn runs and is cut down to the trace when it ends (0039). Card numbers are removed before anything is kept (0043). The caller's token is never written.
- **No model is given earlier turns.** A call holds the current message, and for wording the current results. Memory across sessions is not built.
- **Consent.** Where the deployment names purposes in `requiredConsent`, an action whose data is not public runs only for a customer who consented to each; without it the request is refused and audited. Anything but a clear yes, and a consent store that fails, is a no.
- **Disclosure.** The first answer of a session carries the pack's disclosure that the customer talks to an automated assistant, and that it was shown is audited (`runtime.disclosure.shown`).
- **Audit.** Every turn writes `runtime.turn.completed`, `runtime.turn.refused` or `runtime.turn.failed`, with the turn id as request id, how it was handled, and no content.
