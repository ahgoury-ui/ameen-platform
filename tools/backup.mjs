/**
 * Writes an encrypted copy of everything the configured store holds into a directory, while the server
 * goes on serving. Reads the variables of the server (STORE, STORE_PATH, STORE_URL_REF) and BACKUP_KEY_REF.
 * For PostgreSQL, STORE_URL_REF names the connection string of the role for backups (docs/guides/deploy.md).
 * Usage: node tools/backup.mjs <directory> [--keep <how many of the newest stay>]
 */
import { isPlatformError } from '@ameen/kernel';
import { runBackup } from '@ameen/server';

try {
  for (const line of await runBackup(process.env, process.argv.slice(2))) console.log(line);
} catch (error) {
  console.error(`backup: ${isPlatformError(error) ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
