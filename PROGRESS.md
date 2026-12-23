# Progress

Status values: not started, in progress, done. Builders and reviewers follow Part 4 of `docs/plan/3-BUILD_PLAN.md`.

## Phase A — Foundation

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP00 | Repository bootstrap | Opus | Fable | done | 2026-12-23 |
| WP01 | Kernel | Fable | Opus | not started | |
| WP02 | Store | Opus | Fable | not started | |
| WP03 | Trust | Fable | Opus | not started | |
| WP04 | Identity and policy | Fable | Opus | not started | |
| WP05 | Model gateway | Opus | Fable | not started | |
| WP06 | Action gateway | Fable | Opus | not started | |
| WP07 | Packs | Opus | Fable | not started | |
| WP08 | Agent runtime | Fable | Opus | not started | |
| WP09 | Server, web channel, widget | Opus | Fable | not started | |

**Milestone A:** clean platform at v4 parity, isolation and zero-downtime proven. Not reached.

## Phase B — Pilot-ready

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP10 | Control plane and console | Opus | Fable | not started | |
| WP11 | Connect your own systems | Opus | Fable | not started | |
| WP12 | Knowledge | Opus | Fable | not started | |
| WP13 | Evaluations and model upgrade pipeline | Opus | Fable | not started | |
| WP14 | Deploy anywhere | Opus | Fable | not started | |
| WP15 | Observability, operations and audit evidence | Opus | Fable | not started | |
| WP16 | Security hardening | Fable | Opus | not started | |

**Milestone B:** ready for a supervised pilot with a real customer. Not reached.

## Phase C — Product

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP17 | Rules, workflows, human handoff | Opus | Fable | not started | |
| WP18 | WhatsApp and voice | Opus | Fable | not started | |
| WP19 | Product surface | Opus | Fable | not started | |
| WP20 | Fourth industry: clinic pack | Opus | Fable | not started | |

## Phase D — Frontier (built when a customer asks)

| WP | Title | Builder | Reviewer | Status | Date |
|---|---|---|---|---|---|
| WP21 | Outbound outreach | Fable designs, Opus builds | Fable | not started | |
| WP22 | Customers' own AI agents | Fable designs, Opus builds | Fable | not started | |
| WP23 | Enterprise options | Fable designs, Opus builds | Fable | not started | |

## Owner actions

1. **Free space on drive C:.** It had 0 bytes free on 2026-12-23 (about 700 MB later). `npm install` and the tests need the OS temp directory and the npm cache. Until space is freed, run with `TEMP`, `TMP` and `npm_config_cache` pointing at a folder on D: (the build sessions use `D:\ameen-wp00-tmp`).
2. **Install a container runtime (Docker Desktop or Podman).** Needed for: WP02 "suite green on PostgreSQL through a container", WP09 "two nodes on PostgreSQL with a rolling restart", WP14 image and chart tests. Without it those acceptance items cannot be verified on this machine and the work packages cannot be marked done.
3. **Create a GitHub repository and push `main`.** The workflow `.github/workflows/verify.yml` has never run on GitHub; it is needed for the CI parts of WP02 and WP14.
4. **Delete `D:\ameen-wp00-tmp`** when no build session is running (npm cache, temp files and review fixtures; nothing depends on it).

## Log

### WP00 — Repository bootstrap — done 2026-12-23

- **Built:** npm workspaces with 14 empty packages (`@ameen/*`), strict TypeScript with project references, `node:test` through `tsx`, placeholder apps, packs and deploy folders, `AGENTS.md`, GitHub Actions workflow. `npm run verify` runs seven stages: typecheck, boundaries, size, tests, banned words, pack evaluations, dependency audit.
- **Tools:** `tools/check-boundaries.mjs`, `tools/check-banned-words.mjs`, `tools/check-size.mjs`, `tools/run-tests.mjs`, `tools/run-pack-evals.mjs`, `tools/run-audit.mjs`, `tools/verify.mjs`.
- **Decisions:** 0001 dependency table (downward only; single deviation: `server` may import `channels` and `control-plane`; global Web Crypto allowed only in `apps/`), 0002 banned-word list, 0003 toolchain (TypeScript pinned to 6.0.3; audit reports "skipped: offline" locally and must be online in CI).
- **Review:** Fable, three rounds. Round 1: same-layer imports allowed, global Web Crypto bypass, loader aliases unseen, banned-word check scanning ignored files and false positives. Round 2: crypto rule wrongly applied to browser apps. Round 3: all confirmed fixed, no open defects.
- **Verify:** green, 173 of 173 tests, 0 vulnerabilities.
- **Carried forward:** same-layer packages reach each other only through kernel ports, so WP01 must define ports for the audit ledger and for running a turn; L2 packages test against a `StoragePort` fake, not the `store` package. `tools/run-pack-evals.mjs` fails once a pack has an evaluation set and no runner (expected from WP07). "Only `server` constructs adapters" is checked by class-name convention only.
