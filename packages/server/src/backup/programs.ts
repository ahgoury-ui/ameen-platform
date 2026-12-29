/** What `tools/backup.mjs` and `tools/restore.mjs` do: the settings of the server and a few of their own, and what is said to the operator. */
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { ErrorCodes, PlatformError, configFromEnv, loadConfig, parseSecretRef } from '@ameen/kernel';
import type { CopyPlace } from '@ameen/store';
import { createLocalSigner } from '@ameen/trust';
import { sealingFor } from '../keys/sealing.js';
import { parseSigningKeys } from '../secrets.js';
import { takeBackup } from './backup.js';
import { parseBackupKey } from './copy-file.js';
import { restoreBackup } from './restore.js';

export type Environment = Readonly<Record<string, string | undefined>>;

const invalid = (problem: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, problem);

/** A secret named by the variable, as `env:NAME` or `file:path`. Neither the value nor a part of it is ever said. */
async function secretOf(environment: Environment, variable: string, what: string): Promise<string> {
  const ref = environment[variable];
  if (!ref) throw invalid(`${variable} must name ${what}, as env:NAME or file:path`);
  let value: string | undefined;
  try {
    const { scheme, locator } = parseSecretRef(ref);
    if (scheme === 'env') value = environment[locator];
    // As for the server: a name without a directory is in SECRETS_DIR.
    if (scheme === 'file') value = await readFile(isAbsolute(locator) ? locator : join(environment['SECRETS_DIR'] ?? '.', locator), 'utf8');
  } catch {
    // Said below, without what the system answered.
  }
  if (!value?.trim()) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `the secret that ${variable} names (${what}) cannot be read here`);
  return value.trim();
}

async function placeOf(environment: Environment, variable: string, role: string): Promise<CopyPlace> {
  const { store } = loadConfig(configFromEnv(environment));
  if (store.kind === 'memory') throw invalid('STORE=memory keeps nothing that could be copied; name the store of the server with STORE');
  if (store.kind === 'sqlite') return { kind: 'sqlite', path: store.path ?? '' };
  const url = await secretOf(environment, variable, role);
  // What `install.sh` puts there until somebody fills it in.
  if (url === 'none') throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `nobody has written ${role} into the secret that ${variable} names yet (docs/guides/deploy.md)`);
  return { kind: 'postgres', url };
}

const rowsIn = (counts: Readonly<Record<string, number>>): number => Object.values(counts).reduce((sum, count) => sum + count, 0);

/** Returns the lines to print. */
export async function runBackup(environment: Environment, args: readonly string[]): Promise<readonly string[]> {
  const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { keep: { type: 'string' } } });
  const [directory, ...rest] = positionals;
  if (!directory || rest.length > 0) throw invalid('name one directory for the backups');
  const key = parseBackupKey(await secretOf(environment, 'BACKUP_KEY_REF', 'the key backups are encrypted with'));
  const from = await placeOf(environment, 'STORE_URL_REF', 'the connection string of the role for backups');
  const { file, takenAt, bytes, counts, removed, abandoned } = await takeBackup({ from, key, directory, ...(values.keep === undefined ? {} : { keep: Number(values.keep) }) });
  return [`backup: ${file} holds everything up to ${takenAt}: ${rowsIn(counts)} rows, ${bytes} bytes; it was read again and is complete`, ...abandoned.map((name) => `backup: removed ${name}, which a killed backup had left`), ...removed.map((name) => `backup: removed ${name}`)];
}

/** Returns the lines to print. */
export async function runRestore(environment: Environment, args: readonly string[]): Promise<readonly string[]> {
  const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { 'accept-damage': { type: 'string', multiple: true } } });
  const [file, ...rest] = positionals;
  if (!file || rest.length > 0) throw invalid('name one backup');
  const key = parseBackupKey(await secretOf(environment, 'BACKUP_KEY_REF', 'the key the backup was encrypted with'));
  const signer = createLocalSigner(parseSigningKeys(await secretOf(environment, 'SIGNING_KEY_REF', 'the key receipts are signed with')));
  const into = await placeOf(environment, 'OWNER_URL_REF', 'the connection string of the owner role');
  const serviceUrl = into.kind === 'postgres' ? await secretOf(environment, 'STORE_URL_REF', 'the connection string of the server') : undefined;
  // What the server will seal with: the copy is looked at as the server will read it.
  const sealing = sealingFor(loadConfig(configFromEnv(environment)), environment['WRAPPING_KEY_REF'] ? await secretOf(environment, 'WRAPPING_KEY_REF', 'the key the keys of the tenants are wrapped under') : undefined);
  const { takenAt, counts, ledgers, documents, damage, erasing, unreadable, replaced } = await restoreBackup({ file, key, into, signer, sealing, acceptDamage: values['accept-damage'] ?? [], ...(serviceUrl === undefined ? {} : { serviceUrl }) });
  return [
    ...damage.map((line) => `restore: accepted damage: ${line}`),
    ...ledgers.map(({ ledger, records }) => (records > 0 ? `restore: the ledger ${ledger} holds ${records} records` : `restore: the ledger ${ledger} holds no record. That is right only for a tenant that was never used`)),
    ...erasing.map((id) => `restore: the tenant ${id} was being erased when the copy was made: erase it again`),
    ...unreadable.filter((id) => !replaced.includes(id)).map((id) => `restore: the tenant ${id} came back with nothing that can be read, because its key is not there or its list of keys is not whole: erase it again`),
    ...replaced.map((id) => `restore: the tenant ${id} came back with nothing that can be read: the key that is there is another, that of a tenant made later under this id if the keys are those of this deployment. Erasing it here destroys that key too, and with it everything the later tenant stored, in every database and copy: only its configuration can be brought back, from a bundle, and no archive can be read back in. Do it only when the later tenant is not wanted any more (docs/guides/keys.md)`),
    `restore: everything up to ${takenAt} is back: ${rowsIn(counts)} rows, ${documents} files, and ${ledgers.length} ledgers with ${ledgers.reduce((sum, { records }) => sum + records, 0)} records were looked at`,
    'restore: what came after that moment is not there. Make erasures of customers and withdrawals of consent since then again before the server starts (docs/guides/deploy.md)',
  ];
}
