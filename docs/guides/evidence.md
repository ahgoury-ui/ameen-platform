# Evidence

What an auditor gets from the platform, and how they check it without the platform. The platform is designed to support compliance with laws and standards. Nothing here says that a requirement is met.

## Laws and standards beside the platform

The console lists eight frameworks under **Evidence**. Each clause says:

| Column | Meaning |
| --- | --- |
| Whose it is | The platform contributes, a gap of the platform, for the customer, or it does not apply |
| What contributes | A control, with the guides and tests that show it and the records in the ledger |
| Confirmed | In the publisher's own text, only through others, or not at all |

The tables are files in `frameworks/`. To correct a clause, change the file and start the server again. The server refuses a table that contradicts itself. `FRAMEWORKS_DIR` names another directory. Decision [0114](../decisions/0114-frameworks-as-data.md) says what was read and what was not.

## A pack of evidence

You need the permission `evidence.create`: the roles `auditor`, `risk` and `tenant_admin` have it.

1. Open **Evidence** in the console, choose a framework and the first and last day (at most 400 days, in UTC). Or call the API:

   ```
   POST /admin/api/evidence/packs   { "framework": "gdpr", "from": "2026-01-01", "to": "2026-12-31" }
   ```
2. Save the file. The platform does not keep it, only its digest. That it was made is in the ledger (`evidence.pack.created`).
3. Give the auditor the public keys by another way than the file: `npm run verify:ledger` trusts what you name, and a pack that brought its own keys would prove nothing about who made it.

`read-me.txt` in the file explains the others. The people you serve are masked in it. Names of staff are not.

## Checking it offline

```
npm run verify:ledger -- demo-bank-gdpr-2026-01-01-2026-12-31.tar --keys keys.json
npm run verify:ledger -- demo-bank-gdpr-2026-01-01-2026-12-31.tar --keys keys.json --against export.jsonl
```

The tool reads the files and nothing else: no network, no database. It answers `VERIFIED` (exit code 0), `NOT VERIFIED` with what is wrong (1), or that it could not check (2).

| What it finds | What it means |
| --- | --- |
| `file_changed`, `file_missing`, `file_added`, `file_repeated` | The file is not the one that was signed |
| `signature_invalid` | The list was not signed with a key you trust |
| `records_broken` | Records do not follow each other |
| `record_unknown` | With `--against`: a record is not the one in the exported ledger |

Without `--against` you know that the platform signed these records in this order. That they are the records of the ledger, unmasked and whole, only an export of the ledger shows.

**If the download breaks off**, the file has no end and the tool says so. Ask for it again. The end is not given out when the ledger could not record that a pack was made.
