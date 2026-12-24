import type { Clock, TenantId } from '@ameen/kernel';
import type pg from 'pg';
import type { LeaseRequest, LeaseRow } from '../backend.js';
import type { Change, Look, StreamKey } from '../changes.js';
import type { ErrorHandler } from '../front/lifecycle.js';
import { prefixRange } from '../front/text.js';
import type { Dialect, Mode, SqlDatabase, SqlTx, SqlValue } from '../sql/database.js';
import { assertMigrated, loadMigrations, type Migration } from '../sql/migrations.js';
import { Connections } from './connections.js';
import { CHANNEL, NoticeListener } from './listener.js';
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
  readonly maxWaitingCalls: number;
  readonly vectorSearch: VectorSearch | undefined;
  /** For tests. Default: those that ship with this build. */
  readonly migrations?: readonly Migration[];
}

/** What a transaction may see: the rows of one tenant, or the platform's own tables. */
type Reach = { readonly tenant: TenantId } | 'platform';

/** The settings last until the transaction ends, so the pool can give the connection to any tenant next. */
const BEGIN_AS = `SELECT set_config('search_path', '${SCHEMA}', true), set_config('statement_timeout', $1, true),
  set_config('idle_in_transaction_session_timeout', $1, true),
  set_config('app.tenant_id', $2, true), set_config('app.platform', $3, true), floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now`;

const WHERE_NOW = 'SELECT left(pg_walfile_name(pg_current_wal_insert_lsn()), 8) AS timeline, pg_current_snapshot()::text AS snapshot';
const CHANGED = 'changed_tenant AS "tenantId", changed_stream AS "stream", changed_sequence AS "sequence"';

export class PostgresDatabase implements SqlDatabase {
  readonly #settings: PostgresSettings;
  readonly #migrations: readonly Migration[];
  readonly #listener: NoticeListener;
  readonly #connections: Connections;
  readonly #migrator: Migrator;
  #session: Promise<Dialect> | undefined;

  constructor(settings: PostgresSettings, wake: () => void, onError: ErrorHandler) {
    this.#settings = settings;
    this.#migrations = settings.migrations ?? loadMigrations('postgres');
    this.#listener = new NoticeListener(settings.url, wake, onError);
    this.#connections = new Connections(settings, onError);
    this.#migrator = new Migrator(settings.url, this.#migrations);
  }

  tenant<T>(tenantId: TenantId, mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.#transaction({ tenant: tenantId }, mode, work);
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

  /**
   * Reads what the snapshot of the last look could not see yet, by the transaction that wrote it. That
   * is exact, in whatever order transactions commit. The cursor is that snapshot, with the timeline of
   * the server: after a failover, transaction numbers can be used again, so everything counts as new.
   */
  look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    return this.platform('read', async (tx) => {
      const { timeline, snapshot } = (await tx.all<{ timeline: string; snapshot: string }>(WHERE_NOW, []))[0] as { timeline: string; snapshot: string };
      const since = cursor?.startsWith(`${timeline}/`) ? cursor.slice(timeline.length + 1) : null;
      const [from, until] = [prefixes.map((prefix) => prefixRange(prefix)[0]), prefixes.map((prefix) => prefixRange(prefix)[1])];
      const heads = streams.length === 0 ? [] : await tx.all<Change>(`SELECT ${CHANGED} FROM stream_heads($1, $2, $3)`, [since, streams.map(([tenantId]) => tenantId), streams.map(([, stream]) => stream)]);
      const grown = cursor === undefined || prefixes.length === 0 ? [] : await tx.all<Change>(`SELECT ${CHANGED} FROM changed_streams($1, $2, $3)`, [since, from, until]);
      return { cursor: `${timeline}/${snapshot}`, heads, grown };
    });
  }

  async migrate(): Promise<string[]> {
    const applied = await this.#migrator.run();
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
    return this.#connections.lend(async (client) => {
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
