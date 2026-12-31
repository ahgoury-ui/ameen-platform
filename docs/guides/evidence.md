# Evidence

What an auditor gets from the platform, and how they check it without the platform. The platform is designed to support compliance with laws and standards. Nothing here says that a requirement is met.

## Laws and standards beside the platform

The console lists eight frameworks under **Evidence**. Each clause says:

| Column | Meaning |
| --- | --- |
| Whose it is | The platform contributes, a gap of the platform, for the customer, or it does not apply |
| What contributes | A control, and its limits: what it does not do, and what a setting can switch off |
| Confirmed | In the publisher's own text, only through others, or not at all |

The tables are files in `frameworks/`. To correct a clause, change the file and start the server again. The server refuses a table that contradicts itself. `FRAMEWORKS_DIR` names another directory. Decision [0114](../decisions/0114-frameworks-as-data.md) says what was read and what was not.

## A pack of evidence

You need the permission `evidence.create`: the roles `auditor`, `risk` and `tenant_admin` have it.

1. Open **Evidence** in the console, choose a framework and the first and last day (at most 400 days, in UTC). Or call the API:

   ```
   POST /admin/api/evidence/packs   { "framework": "gdpr", "from": "2026-01-01", "to": "2026-12-31" }
   ```
2. Save the file. The platform does not keep it, only its digest. The ledger says that it was begun and how it ended, as below.
3. Give the auditor the public keys by another way than the file: `npm run verify:ledger` trusts what you name, and a pack that brought its own keys would prove nothing about who made it.

`read-me.txt` in the file explains the others. Before you pass a pack on, know what it does and does not hold:

- **The people you serve are masked, but not in what staff wrote.** Fields that name a customer are masked, and numbers and e-mail addresses in other text. A name or a postal address that somebody typed into a reason or a note is not recognised: "Mrs Example of 5 Palm Street complained" stays whole. Read `changes.json`, `break-glass.json` and `records/` first. Names of staff are not masked.
- **There may be records for a part of the period only.** `manifest.json` and `read-me.txt` then say since when (`recordsSince`), and whether earlier ones were removed by the retention schedule or never written (`earlierRecords`).
- **Numbers without a record.** Where records of the period were lost in a failure and a recovery accepted that ([decision 0059](../decisions/0059-recovery-of-a-damaged-ledger.md)), `records/` has a line with `missing` that names their numbers, from the first to the last, and `integrity.json` says what the platform found. The offline check passes over exactly the numbers such a line names and over no others, names them each time it runs, and says that the line alone shows nothing: whoever makes a pack can write such a line for a record that is there. With `--against` the exported ledger must hold no record with one of those numbers and must reach over them; otherwise the pack is `NOT VERIFIED`. Where a record is gone and the ledger's own check does not hold, nobody accepted the loss: no pack is made (`integrity_failed`, the download breaks off) until the damage was looked at and a recovery decided ([decision 0120](../decisions/0120-records-behind-an-accepted-gap.md)). `records` in `manifest.json` counts the numbers of the period, not the records in the file.
- **Emergencies** are those of the period, and earlier ones that nobody had looked at when it began.
- **Data requests** are called open or late as of the day the pack is made, not of the last day of the period.

## Everything of a tenant

For a customer who leaves, or for one who wants to keep what is theirs: one signed file with all the platform keeps of the tenant.

1. Stop the assistant with its switch (**Switches**), so that nothing changes while the file is made.
2. An administrator (`tenant.manage`) asks for it under **Configuration as a file**. A second person decides, who has `privacy.manage`: the personal data of all customers are in it.
3. The administrator carries it out, and finds **Fetch the archive** beside the change for 24 hours, as often as it takes. Over the API:

   ```
   POST /admin/api/archive/changes   { "reason": "the contract ends" }
   POST /admin/api/archive           { "change": "<id of the change>" }
   ```

   The console holds the whole file in the memory of the browser until it is saved. For a large tenant, one with many originals or a long ledger, fetch it directly, with the token of the same person who asked:

   ```
   curl --fail --output archive.tar -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     --data '{"change":"<id of the change>"}' https://<your host>/admin/api/archive
   ```
4. Check it as below, before you erase the tenant.

| In the file | What it is |
| --- | --- |
| `tenant.json`, `configuration.json` | The tenant, and its configuration as a bundle that this platform can put in force again |
| `data/` | The records, by how they are stored and then a directory for each group, with a line of JSON for each record. The conversations are in `data/turns/`, and the requests a person had, with what was said in them, in `data/cases/` |
| `texts/`, `originals/` | The text of each document, and the files themselves with `index.json`, which names them |
| `ledger/` | The whole ledger, which the tool checks as well |
| `manifest.json` | The digests, and in `leftOut` what is not in the file and why |

**What is not in it**: values of secrets, keys and their digests, sessions, what waits for a customer's yes, turns that still run (`runningTurnsLeftOut` counts them), indexes and caches. The platform keeps the original only of pictures and scanned files. Of a document that it read as text it keeps the text.

It is no backup: the platform cannot read it back in. Only `configuration.json` can be.

## Checking it offline

```
npm run verify:ledger -- demo-bank-gdpr-2026-01-01-2026-12-31.tar --keys keys.json
npm run verify:ledger -- demo-bank-gdpr-2026-01-01-2026-12-31.tar --keys keys.json --against export.jsonl
```

The tool reads the files and nothing else: no network, no database. It answers `VERIFIED` (exit code 0), `NOT VERIFIED` with what is wrong (1), or that it could not check (2). A parcel has one verdict, on the line that begins with `verify-ledger:`; what it says of the ledger inside is no verdict on the parcel. Of a file whose signature does not hold it repeats nothing that the file says about itself. Signs that could end a line are shown as `\u{a}`. `--min-sequence <n>` asks that the ledger in an archive, or the export after `--against`, reaches at least that record.

| What it finds | What it means |
| --- | --- |
| `file_changed`, `file_missing`, `file_added`, `file_repeated` | The file is not the one that was signed |
| `signature_invalid` | The list was not signed with a key you trust |
| `records_broken` | Records do not follow each other |
| `record_unknown` | With `--against`: a record is not the one in the exported ledger |
| `records_withheld` | With `--against`: the pack names numbers as missing, and the exported ledger holds a record with one of them |
| `missing_unshown` | With `--against`: the exported ledger does not reach over numbers the pack names as missing, so it cannot show that they were lost |

Without `--against` you know that the platform signed these records in this order. That they are the records of the ledger, unmasked and whole, only an export of the ledger shows.

**If the download breaks off**, the file has no end and the tool says so. Ask for it again. One file of a tenant is made at a time. Whoever takes nothing of it for a minute is let go, so that the next can be made.

## Who took what

A file is made while it is sent, so most of it has left before its end is signed. The ledger therefore has an entry before the first byte. When that cannot be written, nothing is sent and the answer is a refusal.

| Entry | What it means |
| --- | --- |
| `evidence.pack.started`, `tenant.archive.started` | Who asked, for which framework and period or for which change. Written before anything leaves |
| `evidence.pack.created`, `tenant.archive.created` | It was made whole, with its digest. Written before the end is given out. It does not say that the end arrived |
| `evidence.pack.broken_off`, `tenant.archive.broken_off` | It ended early: `reader_gone` or `failed`. Part of it may have left |

An entry that something was started, with no other for the same `id`, means that the server stopped or that the ledger took nothing more. Treat the file as one that may have left in part. The list of packs in the console shows the same states. They also go to your own security system, where that is switched on (guide [Security events](security-export.md)).
