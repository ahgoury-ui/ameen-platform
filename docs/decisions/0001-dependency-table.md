# 0001 — Dependency table and what the boundary check enforces

Date: 2026-12-23. Work package: WP00.

## Context

The architecture says dependencies point downward only (section 3) and that everything sits behind a port (principle 2). Packages in one layer still need each other's abilities: the ledger needs storage, approvals are recorded in the ledger, evaluations run real turns.

## Decision

A package may depend on any package in a lower layer, and on none in its own. It receives what a neighbour offers through a port interface defined in `kernel`, such as `StoragePort` or `PolicyPort`. `server` constructs the implementation and passes it in.

**There is one deviation from section 3 of the architecture: `server` may import `channels` and `control-plane`, which are in its own layer.** `server` is the composition root, "the only place that knows concrete classes", so it has to import what it wires. The reverse direction is rejected, so no cycle is possible.

The table is data in `tools/lib/layers.mjs`. Changing it needs a new decision record.

`tools/check-boundaries.mjs` parses the code rather than searching text. It enforces:

- the table, for static, type-only and dynamic imports, re-exports, `require`, triple-slash references, JSDoc imports in JavaScript files, package manifests (including development dependencies) and `tsconfig.json` references;
- public entries only: no subpath of an `@ameen` package, no relative or absolute import that leaves the package;
- `node:crypto` and the global `crypto` object only under `packages/kernel/src/crypto/`, **with no exemption for tests**: a test that needs a hash uses the crypto registry, so it also exercises it. Names are resolved, so a local variable or an import called `crypto` is accepted;
- no indirect module loader: `createRequire`, `getBuiltinModule`, `module.require`, or `require` used as a value;
- `express` only in `server` and `channels`;
- the same public-entry, `node:crypto`, loader and HTTP rules for `apps/` and `packs/`, which may use any package. `packs/` also follows the global `crypto` rule. **`apps/` is exempt from that one rule:** apps run in the browser, where the kernel's registry cannot run because it is built on `node:crypto`, so the browser's own `crypto` is the only sound source of randomness;
- every directory under `packages/` must be in the table.

## Only `server` constructs concrete adapters

This cannot be proved without type information across packages, so it rests on a naming convention: **a class that implements a port ends in `Adapter`, `Store`, `Provider`, `Executor` or `Connector`.** Outside `server` and tests, `new` on such a class imported from another package is a violation.

## Consequences

The layer rule covers tests too. An L2 package such as `trust` tests against its own small fake of `StoragePort`, not the memory store. Tests that combine packages of one layer belong in a higher layer, normally `server`.

## Limits

Not detected, and left to review:

- adapters built through a factory function, or named against the convention;
- module or property names computed at run time, `eval` and `new Function`;
- a global object reached through a variable, as in `const g = globalThis; g.crypto`;
- Node's private `Module._load`.
