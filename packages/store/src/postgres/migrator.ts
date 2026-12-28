import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCodes, PlatformError, type MigrateOptions } from '@ameen/kernel';
import type pg from 'pg';
import { UNFINISHED, applyMigrations, type AppliedMigration, type Migration, type MigrationTarget, type MigrationTx } from '../sql/migrations.js';
import type { OnlineIndex } from '../sql/migration-check.js';
import { connectionConfig, loadDriver, translate } from './driver.js';
import { APP_ROLE, SCHEMA } from './session.js';

/** Any fixed number: nodes that start together take turns on it. */
const MIGRATION_LOCK = 4_711_002;
const LOCK_LOOK_MS = 200;
const LOCK_WAIT_MS = 10 * 60_000;

export const APPLIED = 'SELECT version, checksum FROM schema_migrations';

/** Runs migrations on a connection of its own, which holds one lock for all of them. */
export class Migrator {
  readonly #running = new Set<pg.Client>();

  constructor(
    private readonly url: string,
    private readonly migrations: readonly Migration[],
    /** Set by the restore that put its mark into this database. */
    private readonly restoring = false,
  ) {}

  async run(options?: MigrateOptions): Promise<string[]> {
    const driver = await loadDriver();
    const client = new driver.Client(connectionConfig(driver, this.url, 'ameen-migrate'));
    // A broken connection also fails the statement that is running, and that is where it is reported.
    client.on('error', () => undefined);
    this.#running.add(client);
    try {
      await client.connect();
      await this.#lock(client);
      return await applyMigrations(targetOf(client, this.restoring), this.migrations, options);
    } catch (error) {
      throw translate(error);
    } finally {
      this.#running.delete(client);
      // Ends the lock too.
      await client.end().catch(() => undefined);
    }
  }

  abandon(): void {
    for (const client of this.#running) void client.end().catch(() => undefined);
  }

  /**
   * Asks again and again instead of waiting inside a statement: CREATE INDEX CONCURRENTLY waits
   * for every statement that is running, and would wait for the one that waits for its lock.
   */
  async #lock(client: pg.Client): Promise<void> {
    const deadline = performance.now() + LOCK_WAIT_MS;
    while (performance.now() < deadline) {
      const { rows } = await client.query<{ taken: boolean }>('SELECT pg_try_advisory_lock($1) AS taken', [MIGRATION_LOCK]);
      if (rows[0]?.taken) return;
      await sleep(LOCK_LOOK_MS);
    }
    throw new PlatformError(ErrorCodes.UNAVAILABLE, 'another process has been migrating this database for ten minutes');
  }
}

function targetOf(client: pg.Client, restoring: boolean): MigrationTarget {
  return {
    async transaction(work) {
      await client.query('BEGIN');
      try {
        const result = await work(migrationTx(client, restoring));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    },
    async online(migration, index) {
      try {
        await prepareSchema(client);
        if (!(await isDone(client, index))) await client.query(migration.sql);
      } catch (error) {
        throw translate(error);
      }
    },
  };
}

function migrationTx(client: pg.Client, restoring: boolean): MigrationTx {
  let prepared = false;
  return {
    applied: async () => {
      const table = await client.query<{ found: string | null }>(`SELECT to_regclass('${SCHEMA}.schema_migrations')::text AS found`);
      if (!table.rows[0]?.found) return [];
      await client.query(`SET search_path = ${SCHEMA}`);
      const { rows } = await client.query<AppliedMigration>(APPLIED);
      return restoring ? rows.filter(({ version }) => version !== UNFINISHED) : rows;
    },
    execute: async (sql) => {
      try {
        if (!prepared) await prepareSchema(client);
        prepared = true;
        await client.query(sql);
      } catch (error) {
        throw translate(error);
      }
    },
    record: async ({ version, checksum }) => {
      await client.query('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)', [version, checksum, Date.now()]);
    },
  };
}

interface FoundIndex {
  readonly valid: boolean;
  readonly quoted: string;
  readonly definition: string;
}

/**
 * Whether the work of an online migration is done already, by an attempt that died before it could
 * record it. A build that failed leaves an invalid index of that name, which must go before the next one.
 */
async function isDone(client: pg.Client, index: OnlineIndex): Promise<boolean> {
  const { rows } = await client.query<FoundIndex>(
    `SELECT i.indisvalid AS valid, quote_ident(c.relname) AS quoted, pg_get_indexdef(c.oid) AS definition FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
    [SCHEMA, index.name],
  );
  const [found] = rows;
  if (index.action === 'drop') return found === undefined;
  if (!found) return false;
  if (!found.valid) {
    await client.query(`DROP INDEX CONCURRENTLY ${SCHEMA}.${found.quoted}`);
    return false;
  }
  const wanted = await definitionOf(client, index);
  if (found.definition === wanted) return true;
  throw new PlatformError(ErrorCodes.CONFLICT, `an index of this name exists with another definition: it is "${found.definition}", and the migration wants "${wanted}"`);
}

/** The definition that the migration asks for, as the server words it: taken from the same index on an empty copy of the table. */
async function definitionOf(client: pg.Client, { name, table, unique, rest }: OnlineIndex): Promise<string> {
  const probe = `${SCHEMA}.ameen_index_probe`;
  await client.query('BEGIN');
  try {
    await client.query(`CREATE TABLE ${probe} (LIKE ${table})`);
    await client.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX ameen_index_probe_definition ON ${probe}${rest}`);
    const { rows } = await client.query<{ definition: string }>(
      `SELECT replace(pg_get_indexdef('${SCHEMA}.ameen_index_probe_definition'::regclass), 'INDEX ameen_index_probe_definition ON ${probe} ',
         format('INDEX %I ON %I.%I ', $1::text, n.nspname, c.relname)) AS definition
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = $2::regclass`,
      [name, table],
    );
    return rows[0]?.definition ?? '';
  } finally {
    await client.query('ROLLBACK');
  }
}

async function prepareSchema(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ role: boolean; schema: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS role, to_regnamespace($2) IS NOT NULL AS schema',
    [APP_ROLE, SCHEMA],
  );
  if (!rows[0]?.role) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the group role ${APP_ROLE} does not exist; create the roles first (docs/guides/store.md)`);
  if (!rows[0].schema) await client.query(`CREATE SCHEMA ${SCHEMA}`);
  // The check of the files reads text as the standard says; the server must read it in the same way.
  await client.query(`SET search_path = ${SCHEMA}; SET standard_conforming_strings = on`);
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)');
}
