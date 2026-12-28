import { readFileSync, readdirSync } from 'node:fs';
import { ErrorCodes, PlatformError, cryptoRegistry, toPlatformError, type MigrateOptions } from '@ameen/kernel';
import { checkMigration, type OnlineIndex } from './migration-check.js';
import { UnreadableSql, type SqlDialect } from './tokens.js';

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
  /** Whether the release that is still running may notice it: a `contract`, or an `expand` with an accepted statement that does more than add. */
  readonly disturbs: boolean;
  /** `sql`, statement by statement. */
  readonly statements: readonly string[];
  readonly checksum: string;
  /** Set for a migration that runs outside a transaction: the index that it builds or drops. */
  readonly index?: OnlineIndex;
}

const FILE = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const HEADER = /^-- phase: (expand|contract)\n(-- transaction: none\n)?/;

const refuse = (version: string, problem: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `migration ${version}: ${problem}`);

/** Reads one migration and enforces the expand/contract rule on it. */
export function parseMigration(fileName: string, text: string, dialect: SqlDialect): Migration {
  const version = FILE.exec(fileName)?.[1];
  if (!version) throw refuse(fileName, 'the file must be named NNNN_lower_case.sql');
  // The checksum must not depend on how git wrote the line ends on this machine.
  const sql = text.replaceAll('\r\n', '\n');
  const header = HEADER.exec(sql);
  if (!header) throw refuse(version, 'the first line must be "-- phase: expand" or "-- phase: contract"');
  const phase = header[1] as MigrationPhase;
  try {
    const { problem, index, statements, disturbs = false } = checkMigration(sql, dialect, phase, header[2] === undefined);
    if (problem !== undefined) throw refuse(version, problem);
    return { version, phase, disturbs: disturbs || phase === 'contract', sql, statements, checksum: cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', sql)), ...(index && { index }) };
  } catch (error) {
    throw error instanceof UnreadableSql ? refuse(version, error.message) : error;
  }
}

/** The migrations that ship with this build. The directory sits beside both src/ and dist/. */
export function loadMigrations(dialect: SqlDialect): Migration[] {
  const directory = new URL(`../../migrations/${dialect}/`, import.meta.url);
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
  return files.map((name) => parseMigration(name, readFileSync(new URL(name, directory), 'utf8'), dialect));
}

/** In the place of a version while a copy is being loaded into the database: decision 0101. */
export const UNFINISHED = 'restore-unfinished';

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
  if (applied.some(({ version }) => version === UNFINISHED)) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'a restore into this database is running, or was cut off: what is in it is not complete. If none is running, begin again with an empty database');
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

/** One transaction that holds the migration lock. */
export interface MigrationTx {
  /** Only what finished. */
  applied(): Promise<readonly AppliedMigration[]>;
  execute(sql: string): Promise<void>;
  record(migration: Migration): Promise<void>;
}

/** What the migrator needs from a database. */
export interface MigrationTarget {
  transaction<T>(work: (tx: MigrationTx) => Promise<T>): Promise<T>;
  /** Runs a migration outside a transaction. After a failure it is run again, so it must first clear up what is half done. */
  online(migration: Migration, index: OnlineIndex): Promise<void>;
}

/** Says in a failure which statement of which migration it was. Internal: the public message does not change. */
async function naming(migration: Migration, statement: number, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    const { code, message, details } = toPlatformError(error);
    throw new PlatformError(code, `migration ${migration.version}, statement ${statement}: ${message}`, { cause: error, details: { ...details, migration: migration.version, statement } });
  }
}

/**
 * Applies what is pending, each migration in its own transaction together with its record. When one
 * fails, those before it stay applied and the next run starts with the one that failed. With
 * `expandOnly`, one that does more than add keeps all of them from being applied.
 */
export async function applyMigrations(target: MigrationTarget, known: readonly Migration[], { expandOnly = false }: MigrateOptions = {}): Promise<string[]> {
  const done: string[] = [];
  for (;;) {
    const next = await target.transaction(async (tx) => {
      const pending = pendingMigrations(known, await tx.applied());
      // Looked at before the first one is applied: half of a release's changes help nobody.
      const contracts = expandOnly ? pending.filter(({ disturbs }) => disturbs).map(({ version }) => version) : [];
      if (contracts.length > 0) throw new PlatformError(ErrorCodes.CONFLICT, `${contracts.join(', ')} would remove what the release that serves may still use; nothing was applied`);
      const [migration] = pending;
      if (migration && !migration.index) {
        for (const [index, statement] of migration.statements.entries()) await naming(migration, index + 1, () => tx.execute(statement));
        await tx.record(migration);
      }
      return migration;
    });
    if (!next) return done;
    if (next.index) {
      const { index } = next;
      await naming(next, 1, () => target.online(next, index));
      await target.transaction((tx) => tx.record(next));
    }
    done.push(next.version);
  }
}

/** Refuses to serve on a schema that this build's migrations have not all reached. */
export function assertMigrated(known: readonly Migration[], applied: readonly AppliedMigration[]): void {
  const pending = pendingMigrations(known, applied);
  if (pending.length > 0) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the database needs ${pending.length} migration(s): run npm run migrate`);
}
