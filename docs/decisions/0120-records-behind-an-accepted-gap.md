# 0120 — Behind an accepted gap: pages of the ledger, and a pack that names the numbers that are missing

Date: 2026-12-30. Work package: WP16, part C, after its first review. Follows decision 0059 (a recovery accepts a lost end of a ledger, and the gap stays).

## What was wrong

After a recovery a ledger holds fewer records than numbers. `ledger.read` gives the next records after a number, so whoever pages by numbers is given records beyond the end that was asked for.

- The console's pages of the ledger and of the receipts (`GET /audit`, `GET /receipts`) showed a record twice or never came to an end.
- An evidence pack over a period with a gap was refused as a conflict, each time it was asked for: the reader took the missing numbers for records that the retention schedule removed while it read.

## Pages

`sections/audit.ts` has one bounded reader for both pages. It leaves out what is above the end that was asked for, and goes down from where it read (`from - 1`), not from the lowest record it was given. A page still looks through at most 1000 numbers; a gap wider than that gives a page with fewer records, or none, and a cursor to go on from.

Every other reader of the ledger was looked at. Those that go on from the last record they were given are right as they are; the list is in the report of the review and not repeated here, because it would not be kept.

## The pack

Where the first record that comes is above the number that is due, and the ledger still keeps what is older than that number (`firstRetained`), the records were not removed by the schedule: a recovery accepted their loss. `records/` then has a line

```json
{ "missing": { "from": 6, "through": 39 }, "why": "…" }
```

and the pack goes on. Where `firstRetained` has passed the number, the schedule took records away while they were read, and the pack is refused as before (`conflict`: ask again).

The offline check (`verify-parcel.ts`) passes over numbers only where such a line names exactly them: it begins at the number after the last record, ends before the next record, is no second line in a row, and holds no number of a record that is there. The digest a record names after such a line is of a record that is not in the pack and is not compared. Without a line a number that is passed over is `records_broken`, as before.

## What this does not show

- A line with `missing` is written by the platform and signed with the pack. It says that the ledger holds no such records; that a recovery accepted the loss is said by `integrity.json`, and proved only by the exported ledger (`--against`).
- What the lost records said is lost. The pack cannot show it.
- A check from before this decision refuses a pack with such a line as `records_broken`, which errs on the safe side.
