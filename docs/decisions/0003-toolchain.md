# 0003 — Toolchain and verify

Date: 2026-12-23. Work package: WP00.

## TypeScript 6.0, not 7

TypeScript 7 is a native compiler and no longer ships the in-process parser API (`ts.createSourceFile`) that the boundary and size checks use. 6.0.3 is the last release that has both that API and the compiler in one package. Moving to 7 means porting `tools/lib/imports.mjs`, `tools/lib/hidden-access.mjs`, `tools/check-boundaries.mjs` and `tools/check-size.mjs` to its new API.

## Source in development, compiled output in production

Each package exports two targets. Under the `ameen-source` condition, `@ameen/<name>` resolves to `src/index.ts`; otherwise it resolves to `dist/index.js`. The compiler configuration and the test runner set the condition, so tests never run against stale output, and production needs no TypeScript loader.

## Verify

`npm run verify` runs typecheck, boundaries, size, tests, banned words, pack evaluations and dependency audit, in that order, and stops at the first failure. Size (rule 11) is an addition to the list in rule 4. Every tool accepts `--root <dir>`, so tests can prove that verify fails on a broken tree.

- **Tests:** finding no test file is a failure.
- **Pack evaluations:** no runner exists yet. With no evaluation sets the stage passes and says so; with any set present it fails. The work package that adds the first set must connect a runner.
- **Dependency audit:** covers what ships, not development dependencies, and fails on high or critical. An unreachable registry is reported as `skipped: offline` and passes, because rule 10 requires verify to work offline. In CI, `AUDIT_REQUIRE_ONLINE=1` turns that into a failure. Any other audit error fails.
- **Function length:** tests are exempt, because a suite is one long callback. They are still held to 400 lines per file.
