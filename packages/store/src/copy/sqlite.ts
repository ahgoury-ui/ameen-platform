import { closeSync, existsSync, fsyncSync, openSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { ErrorCodes, PlatformError, systemClock } from '@ameen/kernel';
import { roomOf } from '../front/waiting.js';
import { loadMigrations, type AppliedMigration, type Migration } from '../sql/migrations.js';
import { SqliteDatabase } from '../sqlite/database.js';
import { ERASURES_TABLE, MIGRATIONS_TABLE, PORTION_BYTES, checkSource, checkTables, migrationsOf, notEmpty, quoted } from './shape.js';
import type { CopyRow, CopyShape, CopySource, CopyTable, CopyTarget } from './types.js';

const PORTION = 100;
const sizeOf = (row: CopyRow): number => row.reduce((sum: number, value) => sum + (typeof value === 'string' || value instanceof Uint8Array ? value.length : 8), 0);
const LOCK_WAIT_MS = 15_000;
/** The files SQLite keeps beside a database. */
const BESIDE = ['', '-wal', '-shm', '-journal'];

async function open(path: string, readOnly: boolean): Promise<DatabaseSync> {
  const { DatabaseSync: Driver } = await import('node:sqlite');
  return new Driver(path, { readOnly, timeout: LOCK_WAIT_MS });
}

function tablesOf(db: DatabaseSync): CopyTable[] {
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> ? ORDER BY name").all(MIGRATIONS_TABLE);
  return names.map(({ name }) => ({ name: String(name), columns: db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(String(name)).map((column) => String(column['name'])) }));
}

export async function sqliteSource(path: string): Promise<CopySource> {
  if (!existsSync(path)) throw new PlatformError(ErrorCodes.NOT_FOUND, `there is no database at ${path}`);
  const db = await open(path, true);
  try {
    // With its write-ahead log, a reader sees one moment for as long as its transaction lasts, and writers go on.
    db.exec('BEGIN');
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(MIGRATIONS_TABLE);
    const migrations = exists ? (db.prepare(`SELECT version, checksum FROM ${MIGRATIONS_TABLE} ORDER BY version`).all() as unknown as AppliedMigration[]) : [];
    checkSource(migrations);
    const shape: CopyShape = { database: 'sqlite', migrations: migrations.map(({ version, checksum }) => ({ version, checksum })), tables: tablesOf(db) };
    return {
      shape,
      async *rows({ name, columns }) {
        const wanted = db.prepare(`SELECT ${columns.map(quoted).join(', ')} FROM ${quoted(name)}`);
        let [portion, size]: [CopyRow[], number] = [[], 0];
        for (const row of wanted.iterate()) {
          const values = columns.map((column) => row[column] as CopyRow[number]);
          portion.push(values);
          size += sizeOf(values);
          if (portion.length < PORTION && size < PORTION_BYTES) continue;
          yield portion;
          [portion, size] = [[], 0];
        }
        if (portion.length > 0) yield portion;
      },
      close: async () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function bringToDisk(path: string, flags: 'r' | 'r+'): void {
  const opened = openSync(path, flags);
  try {
    fsyncSync(opened);
  } finally {
    closeSync(opened);
  }
}

async function migrate(path: string, migrations: readonly Migration[]): Promise<void> {
  const database = new SqliteDatabase({ path, clock: systemClock, pollMs: 1000, durable: false, room: roomOf({}), migrations });
  try {
    await database.migrate();
  } finally {
    await database.close(false);
  }
}

export async function sqliteTarget(path: string, shape: CopyShape, known: readonly Migration[] = loadMigrations('sqlite')): Promise<CopyTarget> {
  const migrations = migrationsOf(shape, known);
  if (BESIDE.some((end) => existsSync(path + end))) throw notEmpty(`there is a database at ${path}`);
  const working = `${path}.restoring`;
  try {
    // Made here and by nobody else, and readable for its owner alone from the first moment.
    closeSync(openSync(working, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new PlatformError(ErrorCodes.CONFLICT, `${working} is there: another restore is running, or one was cut off. If none is running, remove it`);
  }
  let db: DatabaseSync | undefined;
  const discard = async (): Promise<void> => {
    if (db?.isOpen) db.close();
    for (const end of BESIDE) rmSync(working + end, { force: true, maxRetries: 5 });
  };
  try {
    await migrate(working, migrations);
    const into = (db = await open(working, false));
    checkTables(shape, tablesOf(into));
    // The disk is waited for once, by `publish`: until then the file has a name that nobody serves from.
    into.exec('PRAGMA synchronous = OFF; BEGIN IMMEDIATE');
    // What a migration put there is in the copy as well.
    for (const { name } of shape.tables) into.exec(`DELETE FROM ${quoted(name)}`);
    return loader(into, { path, working, shape, known, discard });
  } catch (error) {
    await discard();
    throw error;
  }
}

interface Loading {
  readonly path: string;
  readonly working: string;
  readonly shape: CopyShape;
  readonly known: readonly Migration[];
  readonly discard: () => Promise<void>;
}

function loader(db: DatabaseSync, { path, working, shape, known, discard }: Loading): CopyTarget {
  const erasing = new Set<string>();
  const inserts = new Map<string, StatementSync>(shape.tables.map(({ name, columns }) => [name, db.prepare(`INSERT INTO ${quoted(name)} (${columns.map(quoted).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)]));
  return {
    path: working,
    erasing,
    async write(table, rows) {
      const insert = inserts.get(table);
      if (!insert) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the copy has rows of a table it does not name');
      for (const row of rows) insert.run(...(row as SQLInputValue[]));
      const id = table === ERASURES_TABLE ? shape.tables.find(({ name }) => name === table)?.columns.indexOf('id') ?? -1 : -1;
      if (id >= 0) for (const row of rows) erasing.add(String(row[id]));
    },
    async loaded() {
      db.exec('COMMIT');
      db.close();
      await migrate(working, known);
    },
    async publish() {
      // Whoever made a database there meanwhile keeps it.
      if (BESIDE.some((end) => existsSync(path + end))) throw notEmpty(`there is a database at ${path}`);
      if (BESIDE.slice(1).some((end) => existsSync(working + end))) throw new PlatformError(ErrorCodes.CONFLICT, 'somebody still has the restored file open');
      bringToDisk(working, 'r+');
      renameSync(working, path);
      // The new name must survive a power cut too. Windows opens no directories, and keeps names by itself.
      if (process.platform !== 'win32') bringToDisk(dirname(path), 'r');
    },
    discard,
  };
}
