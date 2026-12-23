import { test } from 'node:test';
import { platformScope } from '@ameen/kernel';
import pg from 'pg';
import { PostgresStore, type ConformanceTarget, type PostgresStoreOptions } from '../src/index.js';

/*
 * Set-up that a deployment's database administrator does once (docs/guides/store.md), done here
 * for a new database per test file. TEST_POSTGRES_URL is the administrator's connection.
 */
export const adminUrl = process.env['TEST_POSTGRES_URL'] ?? '';
const REASON = 'TEST_POSTGRES_URL is not set: PostgreSQL was NOT tested. Run "npm run test:postgres" (needs podman or docker).';

/** Runs `register` when a database is given; otherwise leaves a visible skip, or a failure under REQUIRE_POSTGRES=1. */
export async function withPostgres(what: string, register: () => Promise<void>): Promise<void> {
  if (adminUrl !== '') return register();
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
];
export const TABLES = ['kv', 'documents', 'event_streams', 'events', 'jobs', 'vector_collections', 'vectors', 'blobs'];
const PLATFORM_TABLES = ['tenants', 'directory'];

function urlFor(database: string, user?: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  if (user !== undefined) {
    url.username = user;
    url.password = PASSWORD;
  }
  return url.href;
}

export async function query<R extends pg.QueryResultRow>(url: string, ...statements: (string | [sql: string, params: unknown[]])[]): Promise<R[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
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
  await query(adminUrl, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, `CREATE DATABASE ${database} OWNER ameen_test_owner TEMPLATE template0`);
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

export function postgresTarget(database: TestDatabase, extra: Partial<PostgresStoreOptions> = {}): ConformanceTarget {
  return {
    persistent: true,
    reset: async () => void (await query(database.admin, `TRUNCATE ${[...TABLES, ...PLATFORM_TABLES].map((table) => `ameen.${table}`).join(', ')}`)),
    open: async (options) => new PostgresStore({ ...options, ...extra, url: database.service, pollMs: 20 }),
  };
}
