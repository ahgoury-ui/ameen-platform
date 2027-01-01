# Working in this repository

Ameen Platform: governed AI agents for customer service. `docs/plan/2-ARCHITECTURE.md` is binding, `docs/plan/3-BUILD_PLAN.md` holds the work packages, and `PROGRESS.md` holds the state. This file summarises Part 2 of the build plan; the plan wins if they differ.

## Commands

```
npm ci
npm run verify     # every gate, in order; stops at the first failure
npm test           # tests only
npm run test:postgres           # the store's PostgreSQL tests, in a podman or docker container
npm run test:mutation:store     # every tenant filter removed in turn; also a verify stage
npm run verify:ledger -- <export.jsonl> --keys <keys.json>   # offline check of an exported ledger
npm run verify:usage -- <export.jsonl> --keys <keys.json>    # the same, and what the tenant used counted again
npm run packs:sign              # sign the packs again after a change, with the development key
npm run migrate                 # schema migrations of the configured store
```

Single gates: `npm run typecheck`, `check:boundaries`, `check:size`, `check:words`, `evals`, `audit:deps`.

## Rules

1. **Scope.** Work only in this repository. `../cs-sharia-advisor` is a read-only porting reference. Never copy real organisation names or logos, collected content, customer data, `.env` values, databases, logs or archives. Demo tenants: `demo-bank`, `demo-hotel`, `demo-shop`, `demo-clinic`.
2. **One work package per branch** (`wp-NN-short-name`). Add nothing that is not in it.
3. **Tests first.** Each acceptance item is a test that fails if the behaviour is removed. Never delete, skip or loosen a test to get green.
4. **`npm run verify` passes** at the end of every work package. Never weaken a check.
5. **Dependencies.** Runtime: `express`, `ajv`, and optionally `pg` and `better-sqlite3`. Console: `react`, `react-dom`, `vite`. Anything else needs a decision record. No agent frameworks, ORMs or vendor SDKs.
6. **Boundaries.** Import only from lower layers, only through `@ameen/<name>`. Packages in the same layer reach each other through kernel ports. The single deviation from section 3 of the architecture: `server` may import `channels` and `control-plane`, because it is the composition root. Only `server` constructs concrete adapters. Only `packages/kernel/src/crypto/` uses `node:crypto` or the global `crypto`, tests included; `apps/` may use the browser's global `crypto`, because the kernel registry cannot run there, but never `node:crypto`. Only `server` and `channels` import `express`. No `createRequire` or other indirect loaders. Table and conventions: `docs/decisions/0001-dependency-table.md`.
7. **No industry words** under `packages/` outside tests. Industry behaviour lives in `packs/`. List: `tools/lib/banned-words.mjs`.
8. **Tenant scope.** No storage call without a tenant; the `store` API makes one impossible to express.
9. **Fail closed.** Missing tenant, binding, credential, consent, policy or signature: refuse, return a governed message, write an audit record.
10. **Defaults run offline.** `STORE=memory`, `MODEL_PROVIDER=mock`, no network: the server boots and verify passes.
11. **Size.** No source file over 400 lines, no function over 60. Split instead.
12. **Records.** Keep `PROGRESS.md` current. Put non-obvious choices in `docs/decisions/NNNN-title.md`. Public behaviour gets a short section in `docs/`.
13. **Language.** Strict TypeScript, ES modules, Node 24 LTS. Post-quantum functions are feature-detected and degrade with a recorded notice.
14. **Wording.** Never claim absolute security or compliance; the four forbidden phrases are in `tools/lib/banned-words.mjs`. Say "post-quantum-ready" and "designed to support compliance with …".

## Layout

```
packages/   engine, by layer
  L1 kernel
  L2 store trust policy identity packs
  L3 model-gateway action-gateway knowledge
  L4 agent-runtime evals
  L5 channels control-plane server
apps/       console, widget
packs/      bank, hospitality, generic
deploy/     docker, helm, compose, terraform, openshift, vm
tools/      verify and its checks
docs/       plan, decisions, guides
```

## Conventions

- Tests are named `*.test.ts` and live in the package's `tests/` directory, or beside the source.
- Relative imports use the `.js` extension, as NodeNext requires.
- To use another package, add it to both `dependencies` in `package.json` and `references` in `tsconfig.json`.
