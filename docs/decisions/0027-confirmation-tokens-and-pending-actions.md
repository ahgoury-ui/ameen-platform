# 0027 — Confirmation tokens and pending actions

Date: 2026-12-25. Work package: WP06.

- **Token.** `cfm_` and 32 random bytes from the kernel registry. It exists in the outcome that asks for confirmation and nowhere else: storage holds the pending action under the token's SHA-256 digest, the receipt names that digest.
- **Pending action** (`actions.pending`, key-value). It holds what will run and who may answer: request id, the action's id and version, the checked arguments, the argument digest, actor, customer, session, channel, strategy level, method, the policy block, the expiry, and the ids of everyone the request counts as. It holds no token of any kind, so a confirmed action runs as whoever answers (0029).
- **Bound to tenant, customer, session and arguments.** The record is found only in the answering tenant's own storage, and carries a digest (a seal) over the tenant and every field above. An answer is accepted when the seal holds, the session is the one the question was asked in, and the customer is the one it was asked of. A record that was copied to another tenant or edited matches nothing. For a customer who was never identified there is no customer id to compare: the session alone binds the answer. The seal is not keyed: it stops mistakes and plain edits, not someone who can write storage and compute digests; such a person can change the binding too, and is outside what the gateway defends.
- **Expiry.** 10 minutes unless the decision says otherwise; never under 30 seconds or over 24 hours. A used or expired record is kept an hour longer so that a late answer is told what happened.
- **Single use.** The record is marked used by a write over the version that was read: one answer wins, on any node. Every other answer gets the first outcome once there is one, `conflict` while it is still running, and runs nothing.
- **A no uses the token up.** Anything but `accepted: true` is a no.
- **Decided again at the answer**, as the request that was proposed: same request id, session, actor and arguments (decision 0019). So a limit counts the request once. Then:
  - a rule set of another version than the customer was asked under, or an action of another version: the token is used up, `confirmation_invalid`;
  - deny or escalate: used up, `policy_denied`;
  - step-up: `unauthenticated`, the token stays;
  - no answer from policy: `unavailable`, the token stays.
- **An answer from the wrong session or customer uses nothing up** and is recorded as a `confirmation` refusal that names the pending receipt. An answer in another tenant, or with something that is not a token, is a `token` receipt with the digest of what was presented and no action.
- **Dual control.** When the decision asks for it, the answer must come from a member of staff of the tenant who is none of the persons of the request (actor, whoever it acts for, customer, principal and who answers for it) and holds `conversations.handle`. The session of the answer is the second person's own. The permission is an existing one; a dedicated permission would be an identity change and can be added with the console (WP10).
