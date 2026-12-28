import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type pg from 'pg';
import { connectionConfig, loadDriver, translate } from '../postgres/driver.js';
import { Migrator } from '../postgres/migrator.js';
import { SCHEMA } from '../postgres/session.js';
import { UNFINISHED, loadMigrations, type AppliedMigration, type Migration } from '../sql/migrations.js';
import { ERASURES_TABLE, MIGRATIONS_TABLE, PORTION_BYTES, checkSource, checkTables, migrationsOf, notEmpty, quoted } from './shape.js';
import type { CopyRow, CopyShape, CopySource, CopyTable, CopyTarget } from './types.js';

/** Rows of one fetch at most. */
const PORTION = 25;

interface Column {
  readonly table: string;
  readonly name: string;
  readonly type: string;
}

const COLUMNS = `
  SELECT c.relname AS "table", a.attname AS name, format_type(a.atttypid, NULL) AS type
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> $2 AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
  ORDER BY c.relname, a.attnum`;

const columnsOf = async (client: pg.Client): Promise<Column[]> => (await client.query<Column>(COLUMNS, [SCHEMA, MIGRATIONS_TABLE])).rows;
const tablesOf = (columns: readonly Column[]): CopyTable[] => [...Map.groupBy(columns, ({ table }) => table)].map(([name, own]) => ({ name, columns: own.map((column) => column.name) }));

async function connect(url: string, name: string): Promise<pg.Client> {
  const driver = await loadDriver();
  const client = new driver.Client(connectionConfig(driver, url, name));
  // A broken connection also fails the statement that is running, and that is where it is reported.
  client.on('error', () => undefined);
  try {
    await client.connect();
    return client;
  } catch (error) {
    throw translate(error);
  }
}

const translated = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw translate(error);
  }
};

/** Reads as a role that sees the rows of every tenant and can write none. */
export async function postgresSource(url: string): Promise<CopySource> {
  const client = await connect(url, 'ameen-backup');
  try {
    // Without row_security, a role that would be shown a part of the rows is refused, and does not make a copy with a part of them.
    await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL row_security = off; SET LOCAL search_path = ${SCHEMA}; SET LOCAL statement_timeout = 0; SET LOCAL idle_in_transaction_session_timeout = 0; SET LOCAL extra_float_digits = 1`);
    const migrations = (await client.query<AppliedMigration>(`SELECT version, checksum FROM ${MIGRATIONS_TABLE} ORDER BY version`)).rows;
    checkSource(migrations);
    const columns = await columnsOf(client);
    return {
      shape: { database: 'postgres', migrations, tables: tablesOf(columns) },
      async *rows({ name }) {
        // Every type but bytes as its own text, which reads back as the same value.
        const own = columns.filter(({ table }) => table === name);
        const wanted = own.map((column) => (column.type === 'bytea' ? quoted(column.name) : `${quoted(column.name)}::text`));
        // The database hands over a number of rows and not of bytes. What the widest one holds is asked first, in the same moment, so no portion can hold more.
        const widest = await translated(() => client.query<{ widest: string | null }>(`SELECT max(${wanted.map((value) => `coalesce(octet_length(${value})::bigint, 0)`).join(' + ')}) AS widest FROM ${quoted(name)}`));
        const portion = Math.max(1, Math.min(PORTION, Math.floor(PORTION_BYTES / Math.max(1, Number(widest.rows[0]?.widest ?? 0)))));
        await translated(() => client.query(`DECLARE copied NO SCROLL CURSOR FOR SELECT ${wanted.join(', ')} FROM ${quoted(name)}`));
        for (;;) {
          const { rows } = await translated(() => client.query<CopyRow[number][]>({ text: `FETCH ${portion} FROM copied`, rowMode: 'array' }));
          if (rows.length === 0) break;
          yield rows;
        }
        await translated(() => client.query('CLOSE copied'));
      },
      close: () => client.end().catch(() => undefined),
    };
  } catch (error) {
    await client.end().catch(() => undefined);
    throw translate(error);
  }
}

/**
 * Loads as the owner of the tables. The schema carries a mark from the statement that makes it until
 * `publish`, and with the mark no store serves on it and no migration runs.
 */
export async function postgresTarget(url: string, shape: CopyShape, known: readonly Migration[] = loadMigrations('postgres')): Promise<CopyTarget> {
  const migrations = migrationsOf(shape, known);
  const client = await connect(url, 'ameen-restore');
  let made = false;
  const discard = async (): Promise<void> => {
    await client.end().catch(() => undefined);
    if (!made) return;
    // On a connection of its own: the other one may be what failed.
    const last = await connect(url, 'ameen-restore');
    try {
      await translated(() => last.query(`DROP SCHEMA ${SCHEMA} CASCADE`));
    } finally {
      await last.end().catch(() => undefined);
    }
  };
  try {
    await begin(client);
    made = true;
    await new Migrator(url, migrations, true).run();
    const columns = await columnsOf(client);
    checkTables(shape, tablesOf(columns));
    await client.query(`BEGIN; SET LOCAL search_path = ${SCHEMA}; SET LOCAL statement_timeout = 0; SET LOCAL idle_in_transaction_session_timeout = 0; SELECT set_config('app.platform', 'on', true)`);
    // What a migration put there is in the copy as well. Rows of tenants are made by none.
    for (const { name, columns: own } of shape.tables) if (!own.includes('tenant_id')) await client.query(`DELETE FROM ${quoted(name)}`);
    return loader(client, { url, shape, known, columns, discard });
  } catch (error) {
    await discard().catch(() => undefined);
    throw translate(error);
  }
}

/** Makes the schema with its mark in one step. It fails where there is a schema already, whatever is in it. */
async function begin(client: pg.Client): Promise<void> {
  try {
    await client.query(`BEGIN; CREATE SCHEMA ${SCHEMA}; CREATE TABLE ${SCHEMA}.${MIGRATIONS_TABLE} (version text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL);
      INSERT INTO ${SCHEMA}.${MIGRATIONS_TABLE} VALUES ('${UNFINISHED}', '', 0); COMMIT`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: unknown }).code === '42P06') throw notEmpty(`the database has a schema "${SCHEMA}" already`);
    throw error;
  }
}

interface Loading {
  readonly url: string;
  readonly shape: CopyShape;
  readonly known: readonly Migration[];
  readonly columns: readonly Column[];
  readonly discard: () => Promise<void>;
}

/** The place of a change among the transactions of a server means nothing on another one: each row gets that of the transaction that loads it. */
const parameter = (type: string, at: number): string => (type === 'xid8' ? 'pg_current_xact_id()' : `$${at}::${type}`);

function loader(client: pg.Client, { url, shape, known, columns, discard }: Loading): CopyTarget {
  const erasing = new Set<string>();
  const insert = async (table: CopyTable, rows: readonly CopyRow[]): Promise<void> => {
    const types = table.columns.map((column) => columns.find((one) => one.table === table.name && one.name === column)?.type ?? '');
    const params: (CopyRow[number] | Buffer)[] = [];
    const lines = rows.map((row) => `(${types.map((type, at) => {
      if (type === 'xid8') return parameter(type, 0);
      const value = row[at] ?? null;
      return parameter(type, params.push(value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value));
    }).join(', ')})`);
    const { rowCount } = await client.query(`INSERT INTO ${quoted(table.name)} (${table.columns.map(quoted).join(', ')}) VALUES ${lines.join(', ')}`, params);
    if (rowCount !== rows.length) throw new PlatformError(ErrorCodes.INTERNAL, `${table.name} did not take every row`);
  };
  return {
    path: undefined,
    erasing,
    write: (name, rows) => translated(async () => {
      const table = shape.tables.find((one) => one.name === name);
      if (!table) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the copy has rows of a table it does not name');
      if (name === ERASURES_TABLE) for (const row of rows) erasing.add(String(row[table.columns.indexOf('id')]));
      // The owner, too, writes rows of one tenant at a time: the policies of the tables hold for it.
      const tenant = table.columns.indexOf('tenant_id');
      for (const [id, own] of Map.groupBy(rows, (row) => (tenant < 0 ? '' : String(row[tenant])))) {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
        for (let at = 0; at < own.length; at += PORTION) await insert(table, own.slice(at, at + PORTION));
      }
    }),
    loaded: () => translated(async () => {
      await client.query('COMMIT');
      await new Migrator(url, known, true).run();
      // Until the server has looked at the tables, it plans as if they were empty.
      await client.query(`SET search_path = ${SCHEMA}`);
      for (const { name } of tablesOf(await columnsOf(client))) await client.query(`ANALYZE ${quoted(name)}`);
    }),
    publish: () => translated(async () => {
      await client.query(`DELETE FROM ${SCHEMA}.${MIGRATIONS_TABLE} WHERE version = $1`, [UNFINISHED]);
      await client.end();
    }),
    discard,
  };
}
