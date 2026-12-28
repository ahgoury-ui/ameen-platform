import type { Clock, MigrateOptions, TenantId } from '@ameen/kernel';
import type pg from 'pg';
import type { LeaseRequest, LeaseRow } from '../backend.js';
import type { Look, StreamKey } from '../changes.js';
import type { ErrorHandler } from '../front/lifecycle.js';
import { PLATFORM, type Room } from '../front/waiting.js';
import { assertOpen, type Dialect, type Mode, type SqlDatabase, type SqlTx, type SqlValue } from '../sql/database.js';
import { assertMigrated, loadMigrations, type Migration } from '../sql/migrations.js';
import { Connections } from './connections.js';
import { CHANNEL, NoticeListener } from './listener.js';
import { ChangeLook } from './look.js';
import { APPLIED, Migrator } from './migrator.js';
import { SCHEMA, inspectSession, type VectorSearch } from './session.js';

/** With a working listener, how often to look anyway, in case the connection died without a word. */
const SAFETY_LOOK_MS = 15_000;

export interface PostgresSettings {
  readonly url: string;
  readonly poolSize: number;
  /** Absent: the database's own clock, one for all nodes. */
  readonly clock: Clock | undefined;
  readonly pollMs: number;
  readonly statementTimeoutMs: number;
  readonly room: Room;
  /** For tests. How often consumers are told to check for themselves where a failover would go unnoticed. */
  readonly resyncMs?: number;
  readonly vectorSearch: VectorSearch | undefined;
  /** For tests. Default: those that ship with this build. */
  readonly migrations?: readonly Migration[];
}

/** What a transaction may see: the rows of one tenant, or the platform's own tables. */
type Reach = { readonly tenant: TenantId; readonly mark?: string } | 'platform';

/**
 * The settings last until the transaction ends, so the pool can give the connection to any tenant next.
 * The limit on a statement counts from the next one on; the one on waiting for a lock holds from here,
 * and so for the place that `ENTER_AS` waits for in this same statement.
 */
const BEGIN_AS = `SELECT set_config('search_path', '${SCHEMA}', true), set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true),
  set_config('idle_in_transaction_session_timeout', $1, true),
  set_config('app.tenant_id', $2, true), set_config('app.platform', $3, true), floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now`;
/** For one that writes rows of a tenant: also takes its place beside an erasure. See migration 0002. */
const ENTER_AS = `${BEGIN_AS}, ${SCHEMA}.enter_tenant($2, $4) AS open`;

export class PostgresDatabase implements SqlDatabase {
  readonly #settings: PostgresSettings;
  readonly #migrations: readonly Migration[];
  readonly #listener: NoticeListener;
  readonly #connections: Connections;
  readonly #migrator: Migrator;
  readonly #look: ChangeLook;
  #session: Promise<Dialect> | undefined;

  constructor(settings: PostgresSettings, wake: () => void, onError: ErrorHandler) {
    this.#settings = settings;
    this.#migrations = settings.migrations ?? loadMigrations('postgres');
    this.#listener = new NoticeListener(settings.url, wake, onError);
    this.#connections = new Connections(settings, onError);
    this.#migrator = new Migrator(settings.url, this.#migrations);
    this.#look = new ChangeLook((work) => this.platform('read', work), settings.resyncMs);
  }

  tenant<T>(tenantId: TenantId, mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction({ tenant: tenantId }, mode, work);
  }

  erasing<T>(tenantId: TenantId, mark: string, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction({ tenant: tenantId, mark }, 'write', work);
  }

  platform<T>(mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction('platform', mode, work);
  }

  /** Says that something was appended, not what or by whom: anyone who can connect can listen. */
  async announce(tx: SqlTx): Promise<void> {
    await tx.run(`NOTIFY ${CHANNEL}`, []);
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

  sweepExpired(limit: number): Promise<number> {
    return this.#transaction('platform', 'write', async (_tx, client, now) => {
      const { rows } = await client.query<{ removed: number }>('SELECT sweep_expired($1, $2) AS removed', [now, limit]);
      return rows[0]?.removed ?? 0;
    });
  }

  start(): void {
    this.#listener.start();
  }

  notifies(): boolean {
    return this.#listener.active;
  }

  interval(degraded: boolean): number {
    return this.#listener.active && !degraded ? SAFETY_LOOK_MS : this.#settings.pollMs;
  }

  look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    return this.#look.look(cursor, streams, prefixes);
  }

  async migrate(options?: MigrateOptions): Promise<string[]> {
    const applied = await this.#migrator.run(options);
    // The tables may now belong to this role: look again before serving tenants with it.
    this.#session = undefined;
    return applied;
  }

  ready(): Promise<void> {
    return this.platform('read', async (tx) => {
      assertMigrated(this.#migrations, await tx.all(APPLIED, []));
    });
  }

  async close(force: boolean): Promise<void> {
    if (force) this.#migrator.abandon();
    await Promise.all([this.#listener.stop(), this.#connections.close(force)]);
  }

  async #transaction<T>(reach: Reach, mode: Mode, work: (tx: SqlTx, client: pg.ClientBase, now: number) => Promise<T>): Promise<T> {
    return this.#connections.lend(reach === 'platform' ? PLATFORM : reach.tenant, async (client) => {
      this.#session ??= inspectSession(client, this.#settings.vectorSearch);
      const dialect = await this.#session.catch((error: unknown) => {
        this.#session = undefined;
        throw error;
      });
      // A read sees one moment of the database, however many statements it takes.
      await client.query(mode === 'read' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const timeout = String(this.#settings.statementTimeoutMs);
      const enters = reach !== 'platform' && mode === 'write';
      const params = reach === 'platform' ? [timeout, '', 'on'] : [timeout, reach.tenant, '', ...(enters ? [reach.mark ?? null] : [])];
      const { rows } = await client.query<{ now: number; open?: boolean }>(enters ? ENTER_AS : BEGIN_AS, params);
      if (enters) assertOpen(rows[0]?.open === true, reach.mark);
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
