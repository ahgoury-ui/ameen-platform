/**
 * Loads a backup into a new database, verifies every ledger and reads every document in it, and only
 * then lets a server start on it. Reads the variables of the server (STORE, STORE_PATH, STORE_URL_REF,
 * SIGNING_KEY_REF) and BACKUP_KEY_REF; for PostgreSQL also OWNER_URL_REF, the owner of the tables.
 * Usage: node tools/restore.mjs <backup> [--accept-damage <ledger, such as tenant/demo-shop>]...
 */
import { isPlatformError } from '@ameen/kernel';
import { runRestore } from '@ameen/server';

try {
  for (const line of await runRestore(process.env, process.argv.slice(2))) console.log(line);
} catch (error) {
  console.error(`restore: ${isPlatformError(error) ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
