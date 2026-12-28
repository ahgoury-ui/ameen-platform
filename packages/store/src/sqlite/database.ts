import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCodes, PlatformError, type Clock, type MigrateOptions } from '@ameen/kernel';
import type { LeaseRequest, LeaseRow } from '../backend.js';
import { LOOK_PAGE, type Change, type Look, type StreamKey } from '../changes.js';
import { closed } from '../front/checks.js';
import { SerialQueue, giveWay } from '../front/queue.js';
import { prefixRange } from '../front/text.js';
import { PLATFORM, type Room } from '../front/waiting.js';
import { dot } from '../front/vector-math.js';
import { assertOpen, type Dialect, type Mode, type SqlDatabase, type SqlTx, type SqlValue } from '../sql/database.js';
import { applyMigrations, assertMigrated, loadMigrations, type AppliedMigration, type Migration } from '../sql/migrations.js';
import { takeAnyJobs } from '../sql/work.js';

const BUSY = 5;
const LOCKED = 6;
const LOCK_WAIT_MS = 15_000;

const toFloats = (bytes: Uint8Array): Float32Array => new Float32Array(Uint8Array.from(bytes).buffer);

const SQLITE: Dialect = {
  // A writing transaction holds the only write lock of the whole file.
  lock: '',
  skipLocked: '',
  byCodePoint: '',
  position: '(SELECT value FROM change_position)',
  vector: (vector) => new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength)),
  similarity: (parameter) => `vector_dot(embedding, ${parameter})`,
  nearness: (parameter) => `vector_dot(embedding, ${parameter})`,
  margin: () => 0,
};

function errorNumber(error: unknown): number | undefined {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' ? code & 0xff : undefined;
}

function translate(error: unknown): unknown {
  const code = errorNumber(error);
  if (code === undefined) return error;
  if (code === BUSY || code === LOCKED) return new PlatformError(ErrorCodes.UNAVAILABLE, 'the database file is locked by another process', { cause: error });
  if (/no such table/.test((error as Error).message)) return new PlatformError(ErrorCodes.UNAVAILABLE, 'the database is not migrated: run npm run migrate', { cause: error });
  return new PlatformError(ErrorCodes.INTERNAL, `the database refused a statement: ${(error as Error).message}`, { cause: error });
}

export interface SqliteSettings {
  readonly path: string;
  readonly clock: Clock;
  readonly pollMs: number;
  readonly durable: boolean;
  readonly room: Room;
  /** For tests. Default: those that ship with this build. */
  readonly migrations?: readonly Migration[];
}

/**
 * One SQLite file through Node's built-in driver. The driver is synchronous and one connection
 * holds one transaction, so work runs one piece at a time in this process; between processes the
 * file's write lock decides. Waiting for that lock never blocks the event loop: the holder may be
 * another connection in this very process, which could then not finish.
 */
export class SqliteDatabase implements SqlDatabase {
  readonly #settings: SqliteSettings;
  readonly #migrations: readonly Migration[];
  readonly #statements = new Map<string, StatementSync>();
  #connection: Promise<DatabaseSync> | undefined;
  readonly #queue: SerialQueue;
  #abandoned = false;

  constructor(settings: SqliteSettings) {
    this.#settings = settings;
    this.#queue = new SerialQueue(settings.room);
    this.#migrations = settings.migrations ?? loadMigrations('sqlite');
  }

  tenant<T>(tenantId: string, mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    if (mode === 'read') return this.#transaction(mode, work, tenantId);
    return this.#transaction(mode, async (tx) => {
      // The file has one writer at a time, so what is not marked now is not erased before this commits.
      assertOpen((await tx.all('SELECT 1 FROM erasures WHERE id = $1', [tenantId])).length === 0, undefined);
      return work(tx);
    }, tenantId);
  }

  erasing<T>(tenantId: string, mark: string, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction('write', async (tx) => {
      assertOpen((await tx.all('SELECT 1 FROM erasures WHERE id = $1 AND mark = $2', [tenantId, mark])).length > 0, mark);
      return work(tx);
    }, tenantId);
  }

  platform<T>(mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction(mode, work);
  }

  /** Other processes look into the file now and then; there is nobody to notify. */
  async announce(tx: SqlTx): Promise<void> {
    await tx.run('UPDATE change_position SET value = value + 1', []);
  }

  leaseJobs(queues: readonly string[], request: LeaseRequest): Promise<LeaseRow[]> {
    return this.#transaction('write', (tx) => takeAnyJobs(tx, queues, request));
  }

  sweepExpired(limit: number): Promise<number> {
    return this.#transaction('write', (tx) =>
      tx.run('DELETE FROM kv WHERE (tenant_id, namespace, key) IN (SELECT tenant_id, namespace, key FROM kv WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2)', [tx.now, limit]));
  }

  start(): void {}

  notifies(): boolean {
    return false;
  }

  interval(): number {
    return this.#settings.pollMs;
  }

  /** The cursor is the position up to which changes were reported. Positions are in the order of commits, one for each append. */
  look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    return this.#transaction('read', async (tx) => {
      const [counter] = await tx.all<{ value: number }>('SELECT value FROM change_position', []);
      const now = counter?.value ?? 0;
      // A file restored from a backup counts from an earlier position again.
      const resync = cursor !== undefined && Number(cursor) > now;
      const after = cursor === undefined || resync ? undefined : Number(cursor);
      const heads = await tx.all<Change>(
        `SELECT s.tenant_id AS "tenantId", s.stream, s.last_sequence AS "sequence" FROM json_each($1) AS asked
         CROSS JOIN event_streams s ON s.tenant_id = asked.value ->> 0 AND s.stream = asked.value ->> 1 WHERE s.position > $2`,
        [JSON.stringify(streams), after ?? -1],
      );
      if (after === undefined) return { cursor: String(now), heads, grown: [], more: false, resync };
      // The page is cut before the prefixes are compared, so that a look is short however few match. Its last row comes along to go on from.
      const page = await tx.all<Change & { position: number; wanted: number; place: number }>(
        `SELECT * FROM (
           SELECT tenant_id AS "tenantId", stream, last_sequence AS "sequence", position, row_number() OVER (ORDER BY position) AS place,
             EXISTS (SELECT 1 FROM json_each($1) AS range WHERE stream >= range.value ->> 0 AND stream < range.value ->> 1) AS wanted
           FROM (SELECT * FROM event_streams INDEXED BY event_streams_changed WHERE position > $2 ORDER BY position LIMIT $3)
         ) WHERE wanted OR place = $3 ORDER BY place`,
        [JSON.stringify(prefixes.map(prefixRange)), after, LOOK_PAGE],
      );
      const last = page.at(-1);
      const more = last?.place === LOOK_PAGE;
      return { cursor: String(more ? last.position : now), heads, grown: page.filter(({ wanted }) => wanted === 1), more, resync };
    });
  }

  migrate(options?: MigrateOptions): Promise<string[]> {
    return applyMigrations({
      transaction: (work) => this.#transaction('write', async (tx, db) => {
        db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT');
        return work({
          applied: () => tx.all<AppliedMigration>('SELECT version, checksum FROM schema_migrations', []),
          execute: async (sql) => {
            try {
              db.exec(sql);
            } catch (error) {
              throw translate(error);
            }
          },
          record: async ({ version, checksum }) => void (await tx.run('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)', [version, checksum, tx.now])),
        });
      }),
      // The check of the files admits none for this database: one lock covers the whole file anyway.
      online: () => Promise.reject(new PlatformError(ErrorCodes.INTERNAL, 'SQLite has no online migrations')),
    }, this.#migrations, options);
  }

  ready(): Promise<void> {
    return this.#transaction('read', async (tx) => {
      assertMigrated(this.#migrations, await tx.all<AppliedMigration>('SELECT version, checksum FROM schema_migrations', []));
    });
  }

  async close(force: boolean): Promise<void> {
    this.#abandoned = force;
    await this.#queue.close(force);
    this.#statements.clear();
    (await this.#connection?.catch(() => undefined))?.close();
  }

  async #open(): Promise<DatabaseSync> {
    // Loaded here and not at the top: a process that uses another adapter never touches the driver.
    const { DatabaseSync: Driver } = await import('node:sqlite');
    const db = new Driver(this.#settings.path, { timeout: 0 });
    // FULL: a committed ledger entry survives a power cut, not only a crash of the process.
    const synchronous = this.#settings.durable ? 'FULL' : 'OFF';
    await this.#whenFree(() => db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = ${synchronous}; PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON`));
    db.function('vector_dot', { deterministic: true, directOnly: true }, (a, b) => dot(toFloats(a as Uint8Array), toFloats(b as Uint8Array)));
    return db;
  }

  async #whenFree<T>(step: () => T): Promise<T> {
    const deadline = performance.now() + LOCK_WAIT_MS;
    for (let wait = 1; ; wait = Math.min(wait * 2, 50)) {
      try {
        return step();
      } catch (error) {
        const busy = errorNumber(error) === BUSY || errorNumber(error) === LOCKED;
        if (this.#abandoned) throw closed();
        if (!busy || performance.now() > deadline) throw error;
      }
      await sleep(wait * (0.5 + Math.random()));
    }
  }

  #transaction<T>(mode: Mode, work: (tx: SqlTx, db: DatabaseSync) => Promise<T>, tenantId = PLATFORM): Promise<T> {
    return this.#queue.run(tenantId, () => this.#run(mode, work)).catch((error: unknown) => {
      throw translate(error);
    });
  }

  async #run<T>(mode: Mode, work: (tx: SqlTx, db: DatabaseSync) => Promise<T>): Promise<T> {
    this.#connection ??= this.#open();
    const db = await this.#connection.catch((error: unknown) => {
      this.#connection = undefined;
      throw error;
    });
    await this.#whenFree(() => db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN'));
    try {
      const result = await work(this.#tx(db), db);
      await giveWay();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  #tx(db: DatabaseSync): SqlTx {
    const bind = (params: readonly SqlValue[]): Record<string, SQLInputValue> =>
      Object.fromEntries(params.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
    return {
      dialect: SQLITE,
      now: this.#settings.clock.now(),
      // Within the transaction, too: nothing else can use the connection meanwhile.
      all: async <R>(sql: string, params: readonly SqlValue[]) => {
        await giveWay();
        return this.#prepare(db, sql).all(bind(params)) as R[];
      },
      run: async (sql, params) => {
        await giveWay();
        return Number(this.#prepare(db, sql).run(bind(params)).changes);
      },
    };
  }

  /** Statements are reused; those whose text depends on the data are few in form but not bounded, hence the limit. */
  #prepare(db: DatabaseSync, sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      if (this.#statements.size >= 200) this.#statements.clear();
      this.#statements.set(sql, (statement = db.prepare(sql)));
    }
    return statement;
  }
}
