# 0057 — Permissions for the second person, for interrupted writes and for the kill switches

Date: 2026-12-25. Work package: WP10. Changes one point of 0027.

**Context.** The second person of a held action was whoever had `conversations.handle`, so everyone who reads and answers conversations could release money (0027). A write that was interrupted stayed in `executing` with nobody told (0026). Nobody had the permission to set a kill switch (0044, 0052).

**Decision.**

| Permission | For | Held by (beside `tenant_admin`) |
|---|---|---|
| `actions.confirm` | being the second person of an action that needs two | `operations`, `risk` |
| `actions.settle` | recording what became of an interrupted write | `operations` |
| `break_glass.review` | looking at emergency uses afterwards | `risk` |
| `switches.set` | the kill switch of the tenant | `operations`, `security` |
| `platform.switches.set` | the kill switch of the deployment | `platform:owner` only |

- **A held action** is listed at `/held-actions` and decided by one member of staff who is no person of the request. The checks of 0027 are unchanged; only the permission is another.
- **An interrupted write is never sent again**, by anyone. A note is written before each write and removed when its outcome is known; what is left are the writes nobody knows the end of. They are listed, and the server raises an alert when there is one. Staff look in the system itself and record whether it was carried out, with a note. That writes the receipt the request never had, with a result that says staff recorded it, and settles the request: a repeated message gets that outcome.
- **One person settles.** It changes nothing in any system, it is on the ledger with the note, and it cannot be done twice. Asking for two would leave customers waiting for an answer and add little, because the second person would look at the same screen of the same system. A deployment that wants two leaves the permission with people who work that way.
- **One person stops a tenant or the deployment.** Stopping must not wait. Starting again takes the same permission and is on record like stopping.
- **Break-glass uses** are due for review from the first use. Whoever used the grant cannot review it, nor can a credential they answer for, and a grant that can still be used is not reviewed yet.

**Consequences.** A role map that relied on `conversations.handle` for second approvals now needs `operations` or `risk`. Whoever settles a write can state something false; the ledger says who did, and with which note.
