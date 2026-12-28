/**
 * Applies pending schema migrations to the configured store, and prints their versions.
 * Reads the same variables as the server (STORE, STORE_PATH, STORE_URL_REF). For PostgreSQL,
 * STORE_URL_REF must name the connection string of the owner role, not of the application role.
 * Usage: npm run migrate, or node tools/migrate.mjs where the packages are already built.
 *   --expand-only   for a release that waits beside one that serves (decision 0106): applies nothing
 *                   at all when a pending migration removes something
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { configFromEnv, isPlatformError, loadConfig, parseSecretRef, platformScope } from '@ameen/kernel';
import { MemoryStore, PostgresStore, SqliteStore } from '@ameen/store';

/** @param {string} ref */
function resolveSecret(ref) {
  const { scheme, locator } = parseSecretRef(ref);
  const value = scheme === 'env' ? process.env[locator] : scheme === 'file' ? readFileSync(locator, 'utf8').trim() : undefined;
  if (!value) throw new Error(`cannot resolve the secret reference ${scheme}:${locator} here; use env: or file:`);
  return value;
}

/** @param {import('@ameen/kernel').PlatformConfig['store']} store */
function open({ kind, path, urlRef }) {
  if (kind === 'postgres') return new PostgresStore({ url: resolveSecret(urlRef ?? '') });
  return kind === 'sqlite' ? new SqliteStore({ path: path ?? '' }) : new MemoryStore();
}

try {
  const { values } = parseArgs({ options: { 'expand-only': { type: 'boolean' } } });
  const { store: settings } = loadConfig(configFromEnv(process.env));
  const store = open(settings);
  const scope = platformScope();
  try {
    const applied = await store.platform.migrate(scope, { expandOnly: values['expand-only'] ?? false });
    if (settings.kind === 'memory') console.log('migrate: the memory store has no schema');
    else console.log(applied.length === 0 ? 'migrate: nothing to do' : `migrate: applied ${applied.join(', ')}`);
  } finally {
    await store.platform.close(scope);
  }
} catch (error) {
  console.error(`migrate: ${isPlatformError(error) ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
