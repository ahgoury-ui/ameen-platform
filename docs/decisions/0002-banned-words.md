# 0002 — Banned-word list

Date: 2026-12-23. Work package: WP00.

## Context

Rule 7 keeps industry vocabulary out of `packages/`. Rule 14 forbids four claims everywhere. A list that is too short lets industry logic in; one that is too long bans words the engine needs and invites people to weaken it.

## Decision

The lists are in `tools/lib/banned-words.mjs`.

- **Industry words** apply to every file under `packages/`, and to file and directory names. Tests are exempt: files in a `tests/` directory or named `*.test.*`.
- **Forbidden claims** apply to the whole repository, tests included. The only exemptions are `docs/plan/`, which quotes them, the list itself, and the checker's own test.
- Matching ignores case, accepts plurals, and splits camelCase and snake_case, so an identifier is caught as well as prose. Terms of several words match across spaces, hyphens and line breaks.
- `node_modules`, `dist`, `coverage` and `.git` are not scanned.

## Words left out on purpose

- Needed by the engine: account, balance, transfer, customer, action, amount, limit, payment, card number.
- Ambiguous in software: reservation, booking, guest, checkout, suite, housekeeping, deposit, statement, branch, diagnosis, symptom. The industry sense is covered by compounds such as "room rate" where that is practical.
- `health` is a data classification defined by the architecture.

## Consequences

- `iban` is banned, so WP05 must supply that personal-data recogniser as data or describe it generically.
- The list is English only. Vocabulary in other languages is left to review.
- Adding a word is an ordinary change. Removing one needs a new decision record.
