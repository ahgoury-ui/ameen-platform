/**
 * Runs every gate in order and stops at the first failure.
 * Usage: node tools/verify.mjs [--root <dir>]
 */
import { spawnSync } from 'node:child_process';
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

/** @type {[name: string, args: string[]][]} */
const STAGES = [
  ['typecheck', [tsc, '-b', root]],
  ['boundaries', tool('check-boundaries.mjs')],
  ['size', tool('check-size.mjs')],
  ['tests', tool('run-tests.mjs')],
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
console.log(`\n== summary\n${summary.join('\n')}`);
process.exitCode = failed ? 1 : 0;
