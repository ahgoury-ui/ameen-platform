/**
 * Runs every gate in order and stops at the first failure.
 * Usage: node tools/verify.mjs [--root <dir>]
 * VERIFY_WITHOUT_STORE=1 leaves out the store's mutation tests, for the small trees that the tools' own
 * tests verify. It is refused for this repository.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { repoRoot, rootFromArgs } from './lib/files.mjs';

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

/** @type {[name: string, args: string[]][]} */
const STAGES = [
  ['typecheck', [tsc, '-b', root]],
  ['boundaries', tool('check-boundaries.mjs')],
  ['size', tool('check-size.mjs')],
  ['tests', tool('run-tests.mjs')],
  ...(withoutStore ? [] : [/** @type {[string, string[]]} */ (['store mutations', tool('mutate-store-tenant-filters.mjs')])]),
  ['banned words', tool('check-banned-words.mjs')],
  ['pack evaluations', tool('run-pack-evals.mjs')],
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
  failed = status !== 0;
  summary.push(`${failed ? 'FAIL' : 'PASS'}  ${name} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
}
const noPostgres = process.env['TEST_POSTGRES_URL'] ? (existsSync(join(root, 'node_modules/pg')) ? '' : 'the optional package "pg" is not installed') : 'TEST_POSTGRES_URL is not set';
if (!withoutStore && noPostgres) {
  const required = process.env['REQUIRE_POSTGRES'] === '1';
  failed ||= required;
  summary.push(`${required ? 'FAIL' : 'SKIP'}  PostgreSQL: not tested, because ${noPostgres}; "npm run test:postgres" runs it in a container`);
}
if (!failed && existsSync(join(root, 'packs')) && !withoutStore) summary.push('SKIP  pack evaluations: the packs were loaded and their sets read; no evaluation was run, because there is no runner yet');
console.log(`\n== summary\n${summary.join('\n')}`);
process.exitCode = failed ? 1 : 0;
