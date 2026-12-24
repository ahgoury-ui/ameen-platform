/**
 * Runs the tenant boundary groups of the store conformance suite on one adapter of a prepared
 * copy, and stops at the first failing case. Started by tools/mutate-store-tenant-filters.mjs.
 * Usage: node store-mutant-runner.mjs <copy> <memory|sqlite|postgres> <scratch directory> <label>
 * Exit code: 0 every case passed, 1 a case failed (named on standard output), other: it could not run.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const GROUPS = new Set(['scope', 'isolation']);
const [copy = '', adapter = '', scratch = '', label = ''] = process.argv.slice(2);

/** @param {string} path */
const load = (path) => import(pathToFileURL(join(copy, path)).href);

/** @returns {Promise<{ target: any, end(): Promise<void> }>} */
async function openTarget() {
  if (adapter === 'memory') {
    const { MemoryStore } = await load('src/index.js');
    const target = { persistent: false, reset: async () => {}, open: async (/** @type {any} */ options) => new MemoryStore(options) };
    return { target, end: async () => {} };
  }
  if (adapter === 'sqlite') {
    const { sqliteTarget } = await load('tests/helpers.js');
    mkdirSync(scratch, { recursive: true });
    return { target: sqliteTarget(scratch), end: async () => {} };
  }
  const { createDatabase, postgresTarget } = await load('tests/postgres-admin.js');
  // Without row-level security, so that only the adapter's own filters stand between the tenants.
  // With pgvector, whose search has one filter more to lose than the brute-force one.
  const database = await createDatabase(`mutant_${label}`, { pgvector: true, rowLevelSecurity: false });
  return { target: postgresTarget(database), end: () => database.drop() };
}

const { storeConformance } = await load('src/index.js');
const { target, end } = await openTarget();
const cases = storeConformance(target).filter((/** @type {{ group: string }} */ item) => GROUPS.has(item.group));
if (cases.length < 10) throw new Error('the tenant boundary groups are missing');
try {
  for (const { group, name, run } of cases) {
    try {
      await run();
    } catch (error) {
      console.log(JSON.stringify({ case: `${group}: ${name}`, error: error instanceof Error ? error.message : String(error) }));
      process.exitCode = 1;
      break;
    }
  }
} finally {
  await end();
}
