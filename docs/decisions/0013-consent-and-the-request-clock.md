# 0013 — Consent versions and the clock of a data-subject request

Date: 2026-12-24. Work package: WP03.

> Since WP10: putting a consent text into force needs a second person. See decision 0061.

## Consent is consent to a version

A consent text belongs to a purpose and has a version; a version, once written, never changes its text, and the ledger records the digest of the text. One version per purpose is in force. A person's consent is in force only while the version they agreed to is: when another version is put in force, `ConsentPort.check` answers `outdated_version` and the person has to be asked again. Consent can be given only to the version in force and only in a locale the text exists in. A purpose with no version in force has no consent.

`check` returns the kernel's `ConsentStatus` and writes nothing. `require` is for callers that must refuse: on missing consent it appends `consent.refused` and rejects with `consent_missing`; if the refusal cannot be recorded it rejects with that failure instead, so it never passes. The action gateway records its own `precondition` receipt (WP06).

A record of withdrawn consent is kept, because "withdrawn" and "never given" are different answers, until the retention rule for `consent` removes it or the person's data is erased.

Activation writes the ledger entry, then the pointer that says which version is in force, then the documents (this version active, the others retired). Of two activations at once the pointer lets one through. If a later step fails, the pointer is the truth and repeating the activation completes the rest without a second ledger entry. A version that is still marked active although the pointer names another is not in force: asking to activate it retires the mark and is refused, never answered with "active".

The pointer also lists the versions that were in force before. That list, not the state of a document, says what is retired: a version whose activation set the pointer and then failed to write its document is in force while still marked as a draft, people consent to it, and when the next version replaces it there is no "active" document to find. Without the list it could be activated again, and the earlier consents to it counted again. A version on the list is refused, and the refusal retires its document if that was still undone.

Known and left: when a third version is activated while the second one's activation is still retiring the others, the second one's sweep can mark the third one's document as retired after it was marked active. The pointer names the third version, and `check`, `grant` and `activeVersion`'s choice of version all follow the pointer, so every decision is right; only the `status` shown on that document is wrong, until the activation of the third version is repeated.

Activation is not dual-controlled here. Maker–checker approvals are WP04; the control plane (WP10) should put `activateVersion` behind one.

## The clock

- It starts at `receivedAt`: the moment the request is opened, or an earlier moment the caller states (a letter that arrived on Monday and was entered on Wednesday). A future moment is refused.
- `dueAt = receivedAt + responseDays × 24 h`, with `responseDays` 30 unless configured (1 to 366). Days are 24 hours in UTC: no calendar, no time zone, no working days. Where a law counts differently, the deployment configures fewer days.
- Time is read from the injected `Clock` only.
- The answer is in time up to and including `dueAt`. One millisecond later the request is overdue.
- `clock(request)` gives `running` with the time left, `overdue` with the time past, or `closed` with whether it was closed late.
- `sweepOverdue(scope)` marks each unanswered request whose deadline has passed (`overdueSince`), and appends `dsr.overdue` once per request, however many sweeps run at once: a sweep first takes the request on with a conditional write, the one whose write goes through appends the entry and then marks it recorded, and the others skip it. A sweep that stopped between taking a request on and recording it is taken over by a later sweep after fifteen minutes; only a sweep that stalls for longer than that between the two steps could lead to a second entry. The server calls it on a schedule (WP09); nothing is marked by itself.
- An overdue request stays open and can still be completed or rejected. It is then closed with `closedLate: true`, and the mark stays.
- There is no extension and no pause. If a law allows one and a tenant needs it, it is a field and an entry to add later.

## What a request does

`access` and `portability` ask every source what it holds and hand the result to the caller; the request stores a digest per source, never the data. `erasure` asks every source that can erase to do so, and records for the others how many items they hold and why they keep them (decision 0012). What each source erased is written on the request at once (`erasedSoFar`), so that when a later source fails and the request is repeated, the outcome and the ledger still state the true totals; the failed attempt's ledger entry carries them too. When the request was changed meanwhile, by a note for one, the count is written onto the request as it then is (four attempts). `rectification` is carried out in the tenant's own systems; the request tracks it and is completed with a summary. If a source fails, the request is not completed, the failure is on the ledger, and the call can be repeated: sources must be safe to repeat.

One call carries a request out. `fulfil` first takes the request on with a conditional write (`fulfilmentClaimedAt`), as the sweep does; a second `fulfil` and a `reject` are refused with `conflict` while that claim is fresh, fifteen minutes, and the claim is given back when the call fails or completes. Before this, two calls at once both completed the request and wrote two `dsr.completed` entries with different counts, and a request rejected while a source was erasing ended as completed with both entries on the ledger. A call that holds a request for longer than the claim lasts can find it closed by someone else: it then stops, at the next write of its progress or before it records the completion, records `dsr.fulfilment_failed` with what it erased, and leaves the request as it was closed. Notes and assignment are still possible while a request is carried out. If giving the claim back fails, the request cannot be carried out again until the claim is fifteen minutes old.

A request names its person and holds notes about them, so the register is itself a place where personal data is held. It answers for it like any other source, under the name `requests`: an access request hands over the person's requests, and an erasure states that they are kept, how many and why. The alternative, keeping only a digest of the person's identifier, would leave staff unable to see whose request they are working on. Closed requests are removed by the retention rule for `requests`. Open ones are never removed.
