/**
 * Runs the evaluation sets in packs/<pack>/evals/.
 * No runner exists yet, so a set that is present fails the check instead of being ignored.
 * Usage: node tools/run-pack-evals.mjs [--root <dir>]
 */
import { listFiles, rootFromArgs } from './lib/files.mjs';

const sets = listFiles(rootFromArgs(), 'packs').filter(
  (path) => /^packs\/[^/]+\/evals\//.test(path) && !path.endsWith('/README.md'),
);

if (sets.length === 0) {
  console.log('pack evaluations: no evaluation sets yet');
} else {
  for (const set of sets) console.error(`${set}: no evaluation runner is available`);
  console.error(`pack evaluations: ${sets.length} evaluation files were not run`);
  process.exitCode = 1;
}
