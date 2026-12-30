/**
 * Runs every gate in order and stops at the first failure.
 * Usage: node tools/verify.mjs [--root <dir>]
 * VERIFY_WITHOUT_STORE=1 leaves out the store's mutation tests, for the small trees that the tools' own
 * tests verify. It is refused for this repository.
 * The browser stage says SKIP where there is no browser; REQUIRE_BROWSER=1 makes that a failure. BROWSER_TESTS=elsewhere
 * leaves it to another run, as CI does with a job of its own, and says so. The chart stage says SKIP in the same way where no
 * Helm is named; REQUIRE_CHART_TOOLS=1 and CHART_TESTS=elsewhere are its two words (tools/check-chart.mjs). So does the clouds stage where
 * no OpenTofu is named (tools/check-clouds.mjs). The threat model stage reads the results of the test stage and says SKIP where no
 * test of a control passed here (REQUIRE_CONTROLS=1: any named test that was skipped is a failure); the secrets stage says SKIP where the history is not all here
 * (REQUIRE_HISTORY=1: a failure).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { repoRoot, rootFromArgs } from './lib/files.mjs';
import { SKIPPED } from './lib/find-browser.mjs';

const root = rootFromArgs();
const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc');

/**
 * @param {string} name
 * @returns {string[]}
 */
const tool = (name) => [join(repoRoot, 'tools', name), '--root', root];

const withoutStore = process.env['VERIFY_WITHOUT_STORE'] === '1';
if (withoutStore && (realpathSync(root) === realpathSync(repoRoot) || existsSync(join(root, 'packages/store/migrations')))) {
  console.error('verify: VERIFY_WITHOUT_STORE is only for trees that have no store');
  process.exit(1);
}

/** The checks that belong to this repository run for it whatever is in it: a file that was removed does not remove its check. */
const isRepository = realpathSync(root) === realpathSync(repoRoot);
/** The stages that may say that they did not do all their work, and what that means. Any other stage passes or fails. */
const MAY_SKIP = new Map([['browser', 'nothing was tested'], ['chart', 'nothing was tested'], ['clouds', 'nothing was tested'], ['threat model', 'no test passed here for some of its controls'], ['secrets', 'the history was not searched']]);

/** @type {[name: string, args: string[]][]} */
const STAGES = [
  ['typecheck', [tsc, '-b', root]],
  ['console', tool('build-console.mjs')],
  ['boundaries', tool('check-boundaries.mjs')],
  ['size', tool('check-size.mjs')],
  ['tests', tool('run-tests.mjs')],
  ...(isRepository || existsSync(join(root, 'security/threat-model.json')) ? [/** @type {[string, string[]]} */ (['threat model', tool('check-threat-model.mjs')])] : []),
  ...(withoutStore ? [] : [/** @type {[string, string[]]} */ (['store mutations', tool('mutate-store-tenant-filters.mjs')])]),
  ...(existsSync(join(root, 'tools/browser')) ? [/** @type {[string, string[]]} */ (['browser', tool('run-browser-tests.mjs')])] : []),
  ...(existsSync(join(root, 'tools/chart')) ? [/** @type {[string, string[]]} */ (['chart', tool('check-chart.mjs')])] : []),
  ...(existsSync(join(root, 'tools/clouds')) ? [/** @type {[string, string[]]} */ (['clouds', tool('check-clouds.mjs')])] : []),
  ['banned words', tool('check-banned-words.mjs')],
  ['pack evaluations', tool('run-pack-evals.mjs')],
  ...(isRepository || existsSync(join(root, 'security/secrets-allowed.json')) ? [/** @type {[string, string[]]} */ (['secrets', tool('check-secrets.mjs')])] : []),
  ['dependency audit', tool('run-audit.mjs')],
];

/** @type {string[]} */
const summary = [];
let failed = false;
for (const [name, args] of STAGES) {
  if (failed) {
    summary.push(`----  ${name} (not run)`);
    continue;
  }
  console.log(`\n== ${name}`);
  const started = performance.now();
  const { status, error } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (error) console.error(error.message);
  const skipped = MAY_SKIP.has(name) && status === SKIPPED;
  failed = status !== 0 && !skipped;
  summary.push(`${failed ? 'FAIL' : skipped ? 'SKIP' : 'PASS'}  ${name}${skipped ? `: ${MAY_SKIP.get(name)}` : ''} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
}
const noPostgres = process.env['TEST_POSTGRES_URL'] ? (existsSync(join(root, 'node_modules/pg')) ? '' : 'the optional package "pg" is not installed') : 'TEST_POSTGRES_URL is not set';
if (!withoutStore && noPostgres) {
  const required = process.env['REQUIRE_POSTGRES'] === '1';
  failed ||= required;
  summary.push(`${required ? 'FAIL' : 'SKIP'}  PostgreSQL: not tested, because ${noPostgres}; "npm run test:postgres" runs it in a container`);
}
console.log(`\n== summary\n${summary.join('\n')}`);
process.exitCode = failed ? 1 : 0;
