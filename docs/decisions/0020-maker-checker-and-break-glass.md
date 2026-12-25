# 0020 — Maker–checker approvals and break-glass

Date: 2026-12-24. Work package: WP04.

> Since WP10: uses of break-glass are reviewed, and issuer changes need two people. See decision 0057 and 0058.

Both live in `@ameen/policy` and record through the kernel's `AuditLedgerPort`, which the server gives them from `@ameen/trust`. They ask the kernel's `IdentityPort.authorize` for permissions; policy does not import identity.

## Maker–checker

A package registers a **kind** of change: its name, the permission to propose it, the permission to approve it, whether break-glass may be used for it, and the function that applies it. Policy registers one itself, `policy.rule_set.activate`. A change then goes `pending` → `approved` or `rejected` → `applying` → `applied` or `failed`; a request nobody decides becomes `expired`.

- **The maker cannot decide their own change**, to approve or to reject. Compared are people, not sessions, roles or credentials (see "Changes after review round 1" for exactly what is compared). So the maker cannot approve through a second sign-in, a second role, a key or an agent, and a person for whom a key or an agent made the request cannot approve it either. The check is made before the request's state is looked at, and a refusal is recorded as `approval.refused` with `self_approval`.
- **A decision is a person's.** The checker must be of kind `staff`: an agent, a service, an API key or the system cannot decide, whoever it says it acts for. The checker also needs the kind's approve permission, asked from identity at that moment.
- **What cannot be detected:** listed under "Changes after review round 1".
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

## Changes after review round 1

### Who the maker is

In review, Alice issued an API key, the key stored a rule set that allows everything and asked for its activation, and Alice approved: the check compared the checker with the key's id and with an `onBehalfOf` that the submitter itself supplied.

- **The person behind a credential is on the principal, put there by identity**: the kernel's `Principal` gains the optional `responsible: { kind, id }` (the second and last kernel change of WP04, additive, held by a type test). For an API key it is whoever issued it, through any chain of keys and through rotation; for an agent, the person it acts for (decisions 0015, 0017). Nothing the submitter passes is used: `SubmitInput` has no "on behalf of".
- **Compared, in both directions:** the set {maker's id, id of the person behind the maker} against the set {checker's id, id of the person behind the checker}. Any id in both is `self_approval`. A change request stores the maker's persons (`persons`) for this.
- **A maker without a person is refused** (`maker_without_person`, recorded): a change that needs a second person is asked for by a member of staff or with a credential a member of staff answers for. A service token of the tenant's issuer, an agent acting for a customer and the system cannot be makers of approval-bound changes. That is the safe default; a pipeline uses a key issued by the person who answers for it, and that person cannot approve.
- **A checker is still a member of staff signed in as themselves**: no key and no agent decides, whoever is behind it.

**What cannot be detected:**

- one person holding two subject ids at the identity provider;
- two people who agree, or one who uses a colleague's key or sign-in;
- a key issued before this change: it has no person recorded and cannot be a maker at all (reissue it);
- a person who changes the tenant's staff issuer to keys they hold and signs in as someone else (decision 0017, assigned to WP10);
- a platform operator who signs in for the tenant under two operator accounts.

### What is approved is what is applied

- **The subject comes from the payload.** A kind now gives `subjectOf(payload)`; a subject passed to `submit` that differs is `validation_failed`, and the stored subject is checked against the payload again before applying (`integrity_failed`). In review a request with subject `rule-set:harmless` and a payload naming another version was approved and applied. The entries `approval.submitted`, `approval.approved` and `approval.apply_failed` carry the subject, which for an activation names the version. A break-glass grant limited to a subject is compared with this derived subject, so it cannot be used for another version.
- **An activation names what it replaces.** The payload is `{ version, digest, replaces }`, where `replaces` is the version and digest active when the request was made. It is applied only if that is still the active one (checked, then written by compare-and-set on the pointer). Otherwise the change fails, and `policy.rule_set.activation_void` records which approval was void and what was active instead. In review an approval of v2 put v2 back six days after v3 had replaced v1.
- **Two first activations at once:** the one that loses the race is followed by `policy.rule_set.record_void` naming its `bootstrapped` entry.

### Break-glass ends with the grant

- A change approved by a break-glass use must be applied **before the grant expires** (`applyBy` is the earlier of the grant's expiry and the usual limit). Before, it stayed applicable for 7 days.
- At apply time the grant is looked at again: only its holder applies, the grant must be open and unexpired, and the holder must still hold `break_glass.use`. Otherwise `forbidden`, recorded as `break_glass.refused`.

### An application that was interrupted

*(Completed in round 2, below: a slow application may still finish.)* A crash between `applying` and its end left the change in `applying` for good. Now a change that has been `applying` for more than 15 minutes (`applyStuckMs`) is, at the next attempt to apply it, marked `failed` with `interrupted` and recorded (`approval.apply_failed`); it is **never run again by itself**, because it is not known how far it got. Whoever needs it checks what is in force and asks again. Within the 15 minutes a second applier still gets `conflict`.

## Changes after review round 2

- **`onBehalfOf` is gone from `SubmitInput`** (and from `requestActivation`). Round 1 said so and left the member in: for a staff maker its value reached the ledger's actor, so Alice's request could be recorded as made on behalf of Bob, and Bob was then refused as checker. Who a maker acts for is read from the principal only.
- **A slow application and its takeover.** An application that is not interrupted but slow is marked `failed` after 15 minutes like an interrupted one; another change can then be applied; and the slow one may still finish. Approvals cannot know which. Two things follow:
  - **Every kind's `apply` must be conditional on the state the change was approved against** (the content names what it replaces; `apply` writes by compare-and-set and throws when something else is in force). This is in the contract comment of `ChangeKind.apply`. Rule-set activation does it (`replaces`, round 1). It is not enforced in the type: what "the state" is differs per kind, and a token passed by approvals would be a second copy of what the content must name anyway. Each kind registered later (WP06, WP08, WP10) has this as a review item.
  - **A late finish is recorded.** When the application's final write finds the request no longer `applying`, an `approval.applied_late` entry says that the change did take effect, with the status the request has by then. Before, the ledger said `apply_failed` and nothing more.
- **Test gaps closed:** the subject of a request is checked against its content again before applying (a stored subject changed after approval is `integrity_failed`); both confirmed by removing the check.
