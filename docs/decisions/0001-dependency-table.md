# 0001 — Dependency table and what the boundary check enforces

Date: 2026-12-23. Work package: WP00.

## Context

The architecture says dependencies point downward only, and rule 6 says packages import only from lower layers. Several packages share a layer, and some of them need each other: the audit ledger needs storage, and approvals are recorded in the ledger. Without an explicit order, same-layer imports would either be impossible or become cyclic.

## Decision

A package may depend on any package in a lower layer. Inside a layer, only these dependencies are allowed:

| Layer | Package | May also use |
|---|---|---|
| L2 | `trust` | `store` |
| L2 | `policy` | `store`, `trust` |
| L2 | `identity` | `store`, `trust`, `policy` |
| L2 | `packs` | `store`, `trust`, `policy` |
| L3 | (none) | Gateways receive each other's abilities as kernel ports, for example `ModelPort` for embeddings in `knowledge` |
| L4 | `evals` | `agent-runtime`, because evaluations run real turns |
| L5 | `server` | `channels`, `control-plane`, because it is the composition root |

The table is data in `tools/lib/layers.mjs`. A test proves it has no cycle. Changing it needs a new decision record.

`tools/check-boundaries.mjs` enforces, with the TypeScript parser rather than text search:

- the table, for static, type-only and dynamic imports, re-exports, `require`, `process.getBuiltinModule`, package manifests (including development dependencies) and `tsconfig.json` references;
- public entries only: no subpath of an `@ameen` package, no relative or absolute import that leaves the package;
- `node:crypto` only under `packages/kernel/src/crypto/`, **with no exemption for tests**: a test that needs a hash uses the crypto registry, so it also exercises it;
- `express` only in `server` and `channels`;
- the same public-entry, crypto and HTTP rules for `apps/` and `packs/`. Apps and packs may use any package;
- every directory under `packages/` must be in the table.

## Only `server` constructs concrete adapters

This cannot be proved without type information, so it rests on a naming convention: **a class that implements a port ends in `Adapter`, `Store`, `Provider`, `Executor` or `Connector`.** Outside `server` and tests, `new` on such a class imported from another package is a violation.

## Limits

Not detected, and left to review: adapters built through a factory function or named against the convention; module names computed at run time; the global Web Crypto object, which needs no import.
