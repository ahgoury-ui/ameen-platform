import { test } from 'node:test';
import { platformScope } from '@ameen/kernel';
import type pg from 'pg';
import { PostgresStore, type ConformanceTarget, type PostgresStoreOptions } from '../src/index.js';

/*
 * Set-up that a deployment's database administrator does once (docs/guides/store.md), done here
 * for a new database per test file. TEST_POSTGRES_URL is the administrator's connection.
 */
export const adminUrl = process.env['TEST_POSTGRES_URL'] ?? '';
/** An optional dependency: where it is missing, these tests are skipped like those without a database. */
const driver = await import('pg').then((module) => module.default, () => undefined);
const MISSING = [
  adminUrl === '' ? 'TEST_POSTGRES_URL is not set' : undefined,
  driver ? undefined : 'the optional package "pg" is not installed',
].filter((reason) => reason !== undefined);
const REASON = `${MISSING.join(' and ')}: PostgreSQL was NOT tested. Run "npm run test:postgres" (needs podman or docker).`;

/** Runs `register` when a database is given; otherwise leaves a visible skip, or a failure under REQUIRE_POSTGRES=1. */
export async function withPostgres(what: string, register: () => Promise<void>): Promise<void> {
  if (MISSING.length === 0) return register();
  if (process.env['REQUIRE_POSTGRES'] === '1') {
    test(`PostgreSQL ${what}`, () => {
      throw new Error(`REQUIRE_POSTGRES=1, but ${REASON}`);
    });
  } else {
    test(`PostgreSQL ${what}`, { skip: REASON }, () => {});
  }
}

const PASSWORD = 'local-test-only';
const ROLES = [
  'CREATE ROLE ameen_app NOLOGIN',
  `CREATE ROLE ameen_test_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORD}'`,
  `CREATE ROLE ameen_test_service LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORD}' IN ROLE ameen_app`,
  `CREATE ROLE ameen_test_backup LOGIN NOSUPERUSER BYPASSRLS PASSWORD '${PASSWORD}' IN ROLE pg_read_all_data`,
];
export const TABLES = ['kv', 'documents', 'event_streams', 'events', 'jobs', 'vector_collections', 'vectors', 'blobs'];
const PLATFORM_TABLES = ['tenants', 'directory', 'erasures'];

function urlFor(database: string, user?: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  if (user !== undefined) {
    url.username = user;
    url.password = PASSWORD;
  }
  return url.href;
}

/** The address of the role for backups, which sees every row and writes none. */
export const backupUrl = (database: TestDatabase): string => {
  const url = new URL(database.admin);
  [url.username, url.password] = ['ameen_test_backup', PASSWORD];
  return url.href;
};

/** A connection of the test's own. The caller ends it. */
export async function connect(url: string): Promise<pg.Client> {
  if (!driver) throw new Error(REASON);
  const client = new driver.Client({ connectionString: url });
  await client.connect();
  return client;
}

export async function query<R extends pg.QueryResultRow>(url: string, ...statements: (string | [sql: string, params: unknown[]])[]): Promise<R[]> {
  const client = await connect(url);
  try {
    let rows: R[] = [];
    for (const statement of statements) rows = (await (typeof statement === 'string' ? client.query<R>(statement) : client.query<R>(...statement))).rows;
    return rows;
  } finally {
    await client.end();
  }
}

export interface TestDatabase {
  readonly admin: string;
  readonly owner: string;
  /** What the application uses. */
  readonly service: string;
  drop(): Promise<void>;
}

export interface DatabaseOptions {
  readonly pgvector: boolean;
  /** `false` leaves the adapter's own filters as the only barrier between tenants. */
  readonly rowLevelSecurity: boolean;
  readonly migrated?: boolean;
}

export async function createDatabase(name: string, options: DatabaseOptions): Promise<TestDatabase> {
  for (const role of ROLES) {
    // Roles belong to the server, and other test processes create the same ones: take turns, and accept one that exists.
    await query(adminUrl, 'SELECT pg_advisory_lock(4711)', role).catch((error: { code?: string }) => {
      if (error.code !== '42710') throw error;
    });
  }
  const database = `ameen_${name}_${process.pid}`;
  await query(adminUrl, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, `CREATE DATABASE ${database} OWNER ameen_test_owner TEMPLATE template0`,
    // The data is thrown away, so nothing is gained by waiting for the disk. Everything else is as the server has it.
    `ALTER DATABASE ${database} SET synchronous_commit = off`);
  const urls = { admin: urlFor(database), owner: urlFor(database, 'ameen_test_owner'), service: urlFor(database, 'ameen_test_service') };
  if (options.pgvector) await query(urls.admin, 'CREATE EXTENSION vector');
  if (options.migrated !== false) await migrate(urls.owner);
  if (!options.rowLevelSecurity) await query(urls.admin, ...[...TABLES, ...PLATFORM_TABLES].map((table) => `ALTER TABLE ameen.${table} NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY`));
  return { ...urls, drop: async () => void (await query(adminUrl, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)) };
}

export async function migrate(url: string): Promise<readonly string[]> {
  const store = new PostgresStore({ url });
  try {
    return await store.platform.migrate(platformScope());
  } finally {
    await store.platform.close(platformScope());
  }
}

/** Empties every table. Not with TRUNCATE, which rewrites the files of each table and its indexes. */
export async function clear(database: TestDatabase): Promise<void> {
  await query(database.admin, [...TABLES, ...PLATFORM_TABLES].map((table) => `DELETE FROM ameen.${table}`).join('; '));
}

/**
 * Ends a transaction that holds locks, and its connection, and returns when the server has done so.
 * `end` alone returns before that: the server notices later, and a statement that follows still meets the locks.
 */
export async function letGo(client: pg.Client): Promise<void> {
  const [backend] = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
  await client.query('ROLLBACK');
  await client.end();
  await waitFor(async () => (await query(adminUrl, ['SELECT 1 FROM pg_stat_activity WHERE pid = $1 UNION ALL SELECT 1 FROM pg_locks WHERE pid = $1', [backend?.pid]])).length === 0, 'the server has let go');
}

/** Waits until the server has noticed that the stores of this process, which are closed, have gone. The next test counts connections. */
export async function connectionsGone(): Promise<void> {
  const open = "SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'ameen-%' AND right(datname, length($1)) = $1";
  await waitFor(async () => (await query(adminUrl, [open, [`_${process.pid}`]])).length === 0, 'the connections of the stores are gone');
}

/** Stores that `closeAll` closes, for test files that open many. */
export function storeOpener(): { open(options: PostgresStoreOptions): PostgresStore; closeAll(): Promise<void> } {
  const stores: PostgresStore[] = [];
  return {
    open(options) {
      const store = new PostgresStore({ poolSize: 4, onError: () => {}, ...options });
      stores.push(store);
      return store;
    },
    async closeAll() {
      for (const store of stores.splice(0)) await store.platform.close(platformScope());
      await connectionsGone();
    },
  };
}

export async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (const deadline = performance.now() + 30_000; performance.now() < deadline; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`did not happen in 30 s: ${what}`);
}

export interface Sent {
  readonly sql: string;
  /** How many rows came back. */
  rows: number;
}

/** What the stores of this process ask the database meanwhile. */
export async function recordQueries(work: () => Promise<unknown>): Promise<Sent[]> {
  if (!driver) throw new Error(REASON);
  const prototype = driver.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const { query: original } = prototype;
  const sent: Sent[] = [];
  prototype.query = function (this: unknown, ...args: unknown[]): unknown {
    const entry = { sql: String(args[0]), rows: 0 };
    sent.push(entry);
    const result = original.apply(this, args);
    if (result instanceof Promise) result.then((found: { rows?: unknown[] }) => (entry.rows = found.rows?.length ?? 0), () => undefined);
    return result;
  };
  try {
    await work();
  } finally {
    prototype.query = original;
  }
  return sent;
}

export const countQueries = async (work: () => Promise<unknown>): Promise<string[]> => (await recordQueries(work)).map(({ sql }) => sql);

export function postgresTarget(database: TestDatabase, extra: Partial<PostgresStoreOptions> = {}): ConformanceTarget {
  return {
    persistent: true,
    reset: () => clear(database),
    open: async (options) => new PostgresStore({ poolSize: 4, ...options, ...extra, url: database.service, pollMs: 20 }),
  };
}
