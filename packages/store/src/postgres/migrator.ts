import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type pg from 'pg';
import { applyMigrations, type AppliedMigration, type Migration, type MigrationTarget, type MigrationTx } from '../sql/migrations.js';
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
  ) {}

  async run(): Promise<string[]> {
    const driver = await loadDriver();
    const client = new driver.Client(connectionConfig(driver, this.url, 'ameen-migrate'));
    // A broken connection also fails the statement that is running, and that is where it is reported.
    client.on('error', () => undefined);
    this.#running.add(client);
    try {
      await client.connect();
      await this.#lock(client);
      return await applyMigrations(targetOf(client), this.migrations);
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

function targetOf(client: pg.Client): MigrationTarget {
  return {
    async transaction(work) {
      await client.query('BEGIN');
      try {
        const result = await work(migrationTx(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    },
    async online(migration, index) {
      await prepareSchema(client);
      if (await isDone(client, index)) return;
      await client.query(migration.sql);
    },
  };
}

function migrationTx(client: pg.Client): MigrationTx {
  return {
    applied: async () => {
      const table = await client.query<{ found: string | null }>(`SELECT to_regclass('${SCHEMA}.schema_migrations')::text AS found`);
      if (!table.rows[0]?.found) return [];
      await client.query(`SET search_path = ${SCHEMA}`);
      return (await client.query<AppliedMigration>(APPLIED)).rows;
    },
    execute: async (sql) => {
      await prepareSchema(client);
      await client.query(sql);
    },
    record: async ({ version, checksum }) => {
      await client.query('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)', [version, checksum, Date.now()]);
    },
  };
}

/** An index build that failed leaves an invalid index of that name, which must go before the next attempt. */
async function isDone(client: pg.Client, { name, action }: OnlineIndex): Promise<boolean> {
  const { rows } = await client.query<{ valid: boolean; quoted: string }>(
    `SELECT i.indisvalid AS valid, quote_ident(c.relname) AS quoted FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
    [SCHEMA, name],
  );
  const [found] = rows;
  if (action === 'drop') return found === undefined;
  if (found && !found.valid) await client.query(`DROP INDEX CONCURRENTLY ${SCHEMA}.${found.quoted}`);
  return found?.valid ?? false;
}

async function prepareSchema(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ role: boolean; schema: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS role, to_regnamespace($2) IS NOT NULL AS schema',
    [APP_ROLE, SCHEMA],
  );
  if (!rows[0]?.role) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the group role ${APP_ROLE} does not exist; create the roles first (docs/guides/store.md)`);
  if (!rows[0].schema) await client.query(`CREATE SCHEMA ${SCHEMA}`);
  await client.query(`SET search_path = ${SCHEMA}`);
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)');
}
