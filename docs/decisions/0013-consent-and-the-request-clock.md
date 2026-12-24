# 0013 — Consent versions and the clock of a data-subject request

Date: 2026-12-24. Work package: WP03.

## Consent is consent to a version

A consent text belongs to a purpose and has a version; a version, once written, never changes its text, and the ledger records the digest of the text. One version per purpose is in force. A person's consent is in force only while the version they agreed to is: when another version is put in force, `ConsentPort.check` answers `outdated_version` and the person has to be asked again. Consent can be given only to the version in force and only in a locale the text exists in. A purpose with no version in force has no consent.

`check` returns the kernel's `ConsentStatus` and writes nothing. `require` is for callers that must refuse: on missing consent it appends `consent.refused` and rejects with `consent_missing`; if the refusal cannot be recorded it rejects with that failure instead, so it never passes. The action gateway records its own `precondition` receipt (WP06).

A record of withdrawn consent is kept, because "withdrawn" and "never given" are different answers, until the retention rule for `consent` removes it or the person's data is erased.

Activation is not dual-controlled here. Maker–checker approvals are WP04; the control plane (WP10) should put `activateVersion` behind one.

## The clock

- It starts at `receivedAt`: the moment the request is opened, or an earlier moment the caller states (a letter that arrived on Monday and was entered on Wednesday). A future moment is refused.
- `dueAt = receivedAt + responseDays × 24 h`, with `responseDays` 30 unless configured (1 to 366). Days are 24 hours in UTC: no calendar, no time zone, no working days. Where a law counts differently, the deployment configures fewer days.
- Time is read from the injected `Clock` only.
- The answer is in time up to and including `dueAt`. One millisecond later the request is overdue.
- `clock(request)` gives `running` with the time left, `overdue` with the time past, or `closed` with whether it was closed late.
- `sweepOverdue(scope)` marks each unanswered request whose deadline has passed (`overdueSince`), and appends `dsr.overdue` once per request. The server calls it on a schedule (WP09); nothing is marked by itself.
- An overdue request stays open and can still be completed or rejected. It is then closed with `closedLate: true`, and the mark stays.
- There is no extension and no pause. If a law allows one and a tenant needs it, it is a field and an entry to add later.

## What a request does

`access` and `portability` ask every source what it holds and hand the result to the caller; the request stores a digest per source, never the data. `erasure` asks every source that can erase to do so, and records for the others why they keep their data (decision 0012). `rectification` is carried out in the tenant's own systems; the request tracks it and is completed with a summary. If a source fails, the request is not completed, the failure is on the ledger, and the call can be repeated: sources must be safe to repeat.

A request names its person, so it is itself personal data: closed requests are removed by the retention rule for `requests`. Open ones are never removed.
