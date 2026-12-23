import { readFileSync, readdirSync } from 'node:fs';
import { ErrorCodes, PlatformError, cryptoRegistry } from '@ameen/kernel';

/**
 * `expand` adds without disturbing the release that is still running. `contract` removes what no
 * running release uses any more. See docs/guides/store.md.
 */
export type MigrationPhase = 'expand' | 'contract';

export interface Migration {
  /** The file name without its extension, such as `0001_initial`. */
  readonly version: string;
  readonly phase: MigrationPhase;
  readonly sql: string;
  readonly checksum: string;
}

const FILE = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const HEADER = /^-- phase: (expand|contract)\n/;
/** Statements that a node of the previous release would trip over. */
const BREAKING = /\b(DROP|RENAME|TRUNCATE|DELETE\s+FROM|SET\s+NOT\s+NULL|SET\s+DATA\s+TYPE|ALTER\s+(COLUMN\s+)?"?\w+"?\s+TYPE|REVOKE)\b/i;

const refuse = (version: string, problem: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `migration ${version}: ${problem}`);

/** Reads one migration and enforces the expand/contract rule on it. */
export function parseMigration(fileName: string, text: string): Migration {
  const version = FILE.exec(fileName)?.[1];
  if (!version) throw refuse(fileName, 'the file must be named NNNN_lower_case.sql');
  // The checksum must not depend on how git wrote the line ends on this machine.
  const sql = text.replaceAll('\r\n', '\n');
  const phase = HEADER.exec(sql)?.[1] as MigrationPhase | undefined;
  if (!phase) throw refuse(version, 'the first line must be "-- phase: expand" or "-- phase: contract"');
  const statements = sql.replace(/--[^\n]*/g, '').replace(/'[^']*'/g, "''");
  const breaking = BREAKING.exec(statements);
  if (phase === 'expand' && breaking) throw refuse(version, `${breaking[0]} belongs in a contract migration, in a later release than the code that stops using it`);
  return { version, phase, sql, checksum: cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', sql)) };
}

/** The migrations that ship with this build. The directory sits beside both src/ and dist/. */
export function loadMigrations(dialect: 'sqlite' | 'postgres'): Migration[] {
  const directory = new URL(`../../migrations/${dialect}/`, import.meta.url);
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
  return files.map((name) => parseMigration(name, readFileSync(new URL(name, directory), 'utf8')));
}

export interface AppliedMigration {
  readonly version: string;
  readonly checksum: string;
}

/**
 * What is left to apply. Refuses when an applied migration was edited since, or when a new one
 * sorts before one already applied. Applied versions this build does not know are accepted: while
 * a release rolls out, nodes of the previous build meet a database that is ahead of them.
 */
export function pendingMigrations(known: readonly Migration[], applied: readonly AppliedMigration[]): Migration[] {
  const checksums = new Map(applied.map((row) => [row.version, row.checksum]));
  for (const migration of known) {
    const checksum = checksums.get(migration.version);
    if (checksum !== undefined && checksum !== migration.checksum) throw refuse(migration.version, 'the file changed after it was applied; add a new migration instead');
  }
  const latest = [...checksums.keys()].sort().at(-1) ?? '';
  const pending = known.filter((migration) => !checksums.has(migration.version));
  const late = pending.find((migration) => migration.version < latest);
  if (late) throw refuse(late.version, `it sorts before ${latest}, which is already applied; migrations only go forward`);
  return pending;
}

/** What the migrator needs from a database. All calls run in one transaction that holds the migration lock. */
export interface MigrationTx {
  applied(): Promise<readonly AppliedMigration[]>;
  execute(sql: string): Promise<void>;
  record(migration: Migration): Promise<void>;
}

export async function applyMigrations(tx: MigrationTx, known: readonly Migration[]): Promise<string[]> {
  const pending = pendingMigrations(known, await tx.applied());
  for (const migration of pending) {
    await tx.execute(migration.sql);
    await tx.record(migration);
  }
  return pending.map((migration) => migration.version);
}

/** Refuses to serve on a schema that this build's migrations have not all reached. */
export function assertMigrated(known: readonly Migration[], applied: readonly AppliedMigration[]): void {
  const pending = pendingMigrations(known, applied);
  if (pending.length > 0) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the database needs ${pending.length} migration(s): run npm run migrate`);
}
