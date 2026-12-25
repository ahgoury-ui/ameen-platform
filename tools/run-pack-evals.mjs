/**
 * Checks every pack under packs/: its form, its references, its signature, and that its evaluation
 * sets can be read and name things that exist. It does NOT run the evaluations: there is no runner
 * yet, and the last line says so. Needs `packages/packs` and `packs` built (`npm run evals` does).
 * Usage: node tools/run-pack-evals.mjs [--root <dir>]
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PlatformError, cryptoRegistry } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, checkFiles, createPackLoader, readPackFiles } from '@ameen/packs';
import { listFiles, rootFromArgs } from './lib/files.mjs';

const root = rootFromArgs();

/** @returns {string[]} directories that hold more than a description */
function packIds() {
  if (!existsSync(join(root, 'packs'))) return [];
  const directories = readdirSync(join(root, 'packs'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  return directories.filter((id) => listFiles(root, `packs/${id}`).some((path) => path !== `packs/${id}/README.md`)).sort();
}

/** The hooks this tree was built with. Only a tool may load them by path: a deployment imports packs/hooks.ts. */
async function builtHooks() {
  const path = join(root, 'dist/packs/hooks.js');
  return existsSync(path) ? (await import(pathToFileURL(path).href)).PACK_HOOKS : {};
}

/** @param {unknown} error */
function linesOf(error) {
  if (!(error instanceof PlatformError)) return [error instanceof Error ? error.message : String(error)];
  const issues = error.details?.['issues'];
  return Array.isArray(issues) ? issues.map((issue) => `${issue.path}: ${issue.message}`) : [error.message];
}

const hooks = await builtHooks();
const ids = packIds();
let failed = 0;
let sets = 0;
let cases = 0;
for (const id of ids) {
  try {
    const files = await readPackFiles(join(root, 'packs', id));
    // First without the signature, so that a mistake is named and not only that something changed.
    const { evals } = checkFiles(files, hooks).content;
    // The packs of the repository are signed with its development key; a release signs them again.
    const available = DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
    createPackLoader({ trust: { keys: available, developmentKeys: 'accept' }, hooks }).loadFiles(files, id);
    sets += evals.length;
    cases += evals.reduce((count, set) => count + set.cases.length, 0);
  } catch (error) {
    failed += 1;
    for (const line of linesOf(error)) console.error(`packs/${id}/${line}`);
  }
}
if (failed > 0) {
  console.error(`pack evaluations: ${failed} of ${ids.length} packs do not load. After a change that is meant: npm run packs:sign`);
  process.exitCode = 1;
} else if (ids.length === 0) {
  console.log('pack evaluations: no evaluation sets yet');
} else {
  console.log(`pack evaluations: ${ids.length} packs load; ${sets} evaluation sets with ${cases} cases can be read. NOT RUN: there is no evaluation runner yet`);
}
