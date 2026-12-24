# 0007 — SQLite through `node:sqlite`

Date: 2026-12-24. Work package: WP02.

## Decision

The SQLite adapter uses Node's built-in `node:sqlite`. `better-sqlite3`, which rule 5 allows, is not added.

## Evidence

Checked on Node 24.11.0 (SQLite 3.50.4), Windows:

| Need | `node:sqlite` |
|---|---|
| Transactions, prepared statements, named parameters, `RETURNING`, upsert, row values, `STRICT` | Work |
| WAL, `synchronous=FULL`, two processes on one file | Work; tested with two processes |
| Lock conflicts | Reported with `errcode` 5, which the adapter waits out |
| User functions (vector search) | Work |
| BLOBs | Work, except that an empty `Uint8Array` is bound as NULL. The `bytes` column is nullable for that reason |
| Stability | Experimental: a warning on first use, and the interface may change |

`better-sqlite3` 13.2.0 is a sound alternative: its package contains prebuilt binaries for Node 22 and later on Windows, Linux (glibc and musl) and macOS, x64 and arm64. It was not installed or run here. It would add native binaries, 11 MB compressed, to the supply chain of an adapter that serves single machines and development.

## Consequences

- No dependency, nothing to compile, and nothing to audit.
- Node prints one `ExperimentalWarning` when a SQLite store is first used. It is not suppressed. The module is loaded only then.
- A Node upgrade may break the adapter; the conformance suite would show it. Only `src/sqlite/database.ts` knows the driver, so changing to `better-sqlite3` means changing that file.
- The driver is synchronous: a statement blocks the event loop while it runs, and work in one process is queued. Waiting for another process's lock does not block.
