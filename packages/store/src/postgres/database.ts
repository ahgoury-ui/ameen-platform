import { ErrorCodes, PlatformError, type Clock, type TenantId } from '@ameen/kernel';
import type pg from 'pg';
import type { LeaseRequest, LeaseRow } from '../backend.js';
import { OVERLAP_MS, type Change, type ErrorHandler } from '../changes.js';
import { closed } from '../front/checks.js';
import type { Dialect, Mode, SqlDatabase, SqlTx, SqlValue } from '../sql/database.js';
import { applyMigrations, assertMigrated, loadMigrations, type AppliedMigration, type Migration, type MigrationTx } from '../sql/migrations.js';
import { connectionConfig, loadDriver, translate } from './driver.js';
import { CHANNEL, NoticeListener, encodeNotice } from './listener.js';
import { APP_ROLE, SCHEMA, inspectSession, type VectorSearch } from './session.js';

/** Any fixed number: nodes that start together take turns on it. */
const MIGRATION_LOCK = 4_711_002;
/** With a working listener, how often to poll anyway, in case the connection died without a word. */
const SAFETY_POLL_MS = 15_000;

export interface PostgresSettings {
  readonly url: string;
  readonly poolSize: number;
  /** Absent: the database's own clock, one for all nodes. */
  readonly clock: Clock | undefined;
  readonly pollMs: number;
  readonly statementTimeoutMs: number;
  readonly vectorSearch: VectorSearch | undefined;
}

/** What a transaction may see: the rows of one tenant, or the platform's own tables. */
type Reach = { readonly tenant: TenantId } | 'platform';

/** The settings last until the transaction ends, so the pool can give the connection to any tenant next. */
const BEGIN_AS = `SELECT set_config('search_path', '${SCHEMA}', true), set_config('statement_timeout', $1, true),
  set_config('idle_in_transaction_session_timeout', $1, true),
  set_config('app.tenant_id', $2, true), set_config('app.platform', $3, true), floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now`;

export class PostgresDatabase implements SqlDatabase {
  readonly #settings: PostgresSettings;
  readonly #migrations: readonly Migration[] = loadMigrations('postgres');
  readonly #onError: ErrorHandler;
  readonly #listener: NoticeListener;
  #pool: Promise<pg.Pool> | undefined;
  #session: Promise<Dialect> | undefined;
  #closed = false;

  constructor(settings: PostgresSettings, feed: { publish(change: Change): void; wake(): void }, onError: ErrorHandler) {
    this.#settings = settings;
    this.#onError = onError;
    this.#listener = new NoticeListener(settings.url, (change) => feed.publish(change), () => feed.wake(), onError);
  }

  tenant<T>(tenantId: TenantId, mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction({ tenant: tenantId }, mode, work);
  }

  platform<T>(mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction('platform', mode, work);
  }

  async announce(tx: SqlTx, change: Change): Promise<void> {
    await tx.all(`SELECT pg_notify('${CHANNEL}', $1)`, [encodeNotice(change)]);
  }

  leaseJobs(queues: readonly string[], { tokens, workerId, leaseMs }: LeaseRequest): Promise<LeaseRow[]> {
    return this.#transaction('platform', 'write', async (_tx, client, now) => {
      const { rows } = await client.query<LeaseRow>(
        `SELECT leased_tenant AS "tenantId", leased_job AS "jobId", leased_queue AS "queue", leased_token AS "leaseToken", leased_until AS "leaseExpiresAt"
         FROM lease_jobs($1, $2, $3, $4, $5)`,
        [queues, tokens, workerId, leaseMs, now],
      );
      return rows;
    });
  }

  interval(): number {
    return this.#listener.active ? SAFETY_POLL_MS : this.#settings.pollMs;
  }

  async poll(since: number | undefined): Promise<{ now: number; changes: Change[] }> {
    const result = await this.platform('read', async (tx) => ({
      now: tx.now,
      changes: await tx.all<Change>('SELECT changed_tenant AS "tenantId", changed_stream AS "stream", changed_sequence AS "sequence" FROM changed_streams($1)', [since ?? tx.now - OVERLAP_MS]),
    }));
    this.#listener.start();
    return result;
  }

  async migrate(): Promise<string[]> {
    const applied = await this.#withClient(async (client) => {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
      const versions = await applyMigrations(this.#migrationTx(client), this.#migrations);
      await client.query('COMMIT');
      return versions;
    });
    // The tables may now belong to this role: look again before serving tenants with it.
    this.#session = undefined;
    return applied;
  }

  ready(): Promise<void> {
    return this.platform('read', async (tx) => {
      assertMigrated(this.#migrations, await tx.all<AppliedMigration>('SELECT version, checksum FROM schema_migrations', []));
    });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#listener.stop();
    const pool = await this.#pool?.catch(() => undefined);
    await pool?.end();
  }

  #migrationTx(client: pg.ClientBase): MigrationTx {
    return {
      applied: async () => {
        const table = await client.query<{ found: string | null }>(`SELECT to_regclass('${SCHEMA}.schema_migrations')::text AS found`);
        return table.rows[0]?.found ? (await client.query<AppliedMigration>(`SELECT version, checksum FROM ${SCHEMA}.schema_migrations`)).rows : [];
      },
      execute: async (sql) => {
        await this.#prepareSchema(client);
        await client.query(sql);
      },
      record: async ({ version, checksum }) => {
        await client.query(`INSERT INTO ${SCHEMA}.schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)`, [version, checksum, Date.now()]);
      },
    };
  }

  async #prepareSchema(client: pg.ClientBase): Promise<void> {
    const { rows } = await client.query<{ role: boolean; schema: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS role, to_regnamespace($2) IS NOT NULL AS schema',
      [APP_ROLE, SCHEMA],
    );
    if (!rows[0]?.role) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the group role ${APP_ROLE} does not exist; create the roles first (docs/guides/store.md)`);
    if (!rows[0].schema) await client.query(`CREATE SCHEMA ${SCHEMA}`);
    await client.query(`SELECT set_config('search_path', '${SCHEMA}', true)`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)');
  }

  async #openPool(): Promise<pg.Pool> {
    const driver = await loadDriver();
    const pool = new driver.Pool({ ...connectionConfig(driver, this.#settings.url, 'ameen-store'), max: this.#settings.poolSize });
    // A connection that breaks while idle leaves the pool by itself; the next call opens another.
    pool.on('error', (error) => this.#onError(translate(error)));
    return pool;
  }

  /** Lends a connection and takes it back clean: after a failure it is rolled back, or dropped if that fails too. */
  async #withClient<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    if (this.#closed) throw closed();
    this.#pool ??= this.#openPool();
    let client: pg.PoolClient;
    try {
      client = await (await this.#pool).connect();
    } catch (error) {
      throw translate(error);
    }
    let broken: Error | undefined;
    // While lent out, a dying connection reports to the client, not to the pool.
    const onError = (error: Error): void => void (broken = error);
    client.on('error', onError);
    try {
      return await work(client);
    } catch (error) {
      await client.query('ROLLBACK').catch((failure: Error) => (broken = failure));
      throw translate(error);
    } finally {
      client.off('error', onError);
      client.release(broken);
    }
  }

  async #transaction<T>(reach: Reach, mode: Mode, work: (tx: SqlTx, client: pg.ClientBase, now: number) => Promise<T>): Promise<T> {
    return this.#withClient(async (client) => {
      this.#session ??= inspectSession(client, this.#settings.vectorSearch);
      const dialect = await this.#session.catch((error: unknown) => {
        this.#session = undefined;
        throw error;
      });
      // A read sees one moment of the database, however many statements it takes.
      await client.query(mode === 'read' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const [tenant, platform] = reach === 'platform' ? ['', 'on'] : [reach.tenant, ''];
      const { rows } = await client.query<{ now: number }>(BEGIN_AS, [String(this.#settings.statementTimeoutMs), tenant, platform]);
      const now = this.#settings.clock?.now() ?? (rows[0] as { now: number }).now;
      const result = await work(this.#tx(client, dialect, now), client, now);
      await client.query('COMMIT');
      return result;
    });
  }

  #tx(client: pg.ClientBase, dialect: Dialect, now: number): SqlTx {
    return {
      dialect,
      now,
      all: async <R>(sql: string, params: readonly SqlValue[]) => (await client.query(sql, [...params])).rows as R[],
      run: async (sql, params) => (await client.query(sql, [...params])).rowCount ?? 0,
    };
  }
}
