# 0020 — Maker–checker approvals and break-glass

Date: 2026-12-24. Work package: WP04.

Both live in `@ameen/policy` and record through the kernel's `AuditLedgerPort`, which the server gives them from `@ameen/trust`. They ask the kernel's `IdentityPort.authorize` for permissions; policy does not import identity.

## Maker–checker

A package registers a **kind** of change: its name, the permission to propose it, the permission to approve it, whether break-glass may be used for it, and the function that applies it. Policy registers one itself, `policy.rule_set.activate`. A change then goes `pending` → `approved` or `rejected` → `applying` → `applied` or `failed`; a request nobody decides becomes `expired`.

- **The maker cannot decide their own change**, to approve or to reject. Compared are identities, not sessions or roles: the checker's id must differ from the maker's id and from the id of the person the maker acted for. So the maker cannot approve through a second sign-in, a second role, or an agent, and a person for whom an agent made the request cannot approve it either. The check is made before the request's state is looked at, and a refusal is recorded as `approval.refused` with `self_approval`.
- **A decision is a person's.** The checker must be of kind `staff`: an agent, a service, an API key or the system cannot decide, whoever it says it acts for. The checker also needs the kind's approve permission, asked from identity at that moment.
- **What cannot be detected:** one person holding two different subject ids at the issuer. That is the identity provider's to prevent.
- **The content is bound by digest.** A request holds its payload and the SHA-256 of its canonical JSON. The digest is in the ledger entries of the request and of the approval. Before a decision and before applying, the digest is recomputed from the stored payload; a stored request whose payload no longer matches is `integrity_failed` and is never applied. What is applied is the stored payload, not anything the applier passes in.
- **Expiry.** A request waits 7 days for a decision (`pendingMs`); an approved change must be applied within 7 days (`applyWithinMs`). After either, it is `expired` and a new request is needed.
- **Concurrency.** Each step writes its ledger entry first and then changes the request with compare-and-set on its version. Of two checkers deciding at once, one write succeeds; the other gets `conflict`, and its ledger entry is followed by an `approval.record_void` entry that names it, so the ledger never shows a decision that did not take effect without also saying so. Applying takes the request to `applying` by compare-and-set first, so two appliers cannot both run the change.
- **Applying** needs the propose permission again (it may have been taken away since), and runs the kind's `apply`. A failure is recorded (`approval.apply_failed`) and leaves the request `failed`; nothing retries by itself.
- If the ledger cannot be written, the step does not happen.

## Break-glass

In an emergency the maker may go ahead without a second person. **It replaces the wait and nothing else.**

- **Who:** a member of staff who holds `break_glass.use` *and* the propose permission of the kind. Both are asked again at every use. No agent, service or API key can open or use a grant.
- **A grant** names the kind (optionally one subject), a **reason** of 10 to 2000 characters, an **expiry** (default 60 minutes, at most 4 hours, at least 1 minute) and a number of uses (default 1, at most 10).
- **What it bypasses:** the second person's approval of a pending change, for the grant's holder, on the holder's own request.
- **What it never bypasses:** the kind must be registered and must admit break-glass; the permissions above; the digest binding (the change applied is exactly the pending request); the validation done when the change is applied; the ledger; tenant scope; policy decisions on actions, limits, authentication and token verification. There is no break-glass for a request to act, only for changes to configuration.
- **Record, then act.** Opening writes `break_glass.opened` before the grant exists. A use writes `break_glass.used`, with the grant, the change and its digest, before the grant's use count is taken by compare-and-set and before the change is marked approved (with `breakGlassId` in its decision). If the record cannot be written, nothing happens. A use that loses a race is followed by `break_glass.record_void`. Refusals are recorded as `break_glass.refused`.
- A grant can be closed early by its holder, or by anyone who holds `break_glass.use`.

## Left open

- There is no built-in review of break-glass uses afterwards. The entries are in the ledger for whoever reviews; a queue and reminders for that review belong to the control plane (WP10).
- Only rule-set activation is registered as a kind in this work package. Other packages register theirs (bindings, model routes, autonomy levels) when they are built.
