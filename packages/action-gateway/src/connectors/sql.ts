/**
 * SQL connectors. A connector declares named statements; a call names one and supplies values.
 * The text of a statement comes from the connector definition and from nowhere else: values travel
 * as parameters of the database protocol and are never written into SQL. A read runs in a
 * read-only transaction where the database has one, every statement has a time limit, and the
 * number of rows is bounded. The driver sits behind a factory that is passed in, so this package
 * loads without one.
 */
import { ErrorCodes, SecretValue, isPlatformError, tenantIdOf, type ActionAccess, type ConnectorCall, type ConnectorDef, type JsonValue, type SecretsPort, type TenantScope } from '@ameen/kernel';
import { fail, invalid, iso, isRecord, own } from '../common.js';
import type { Outbound } from '../outbound/guard.js';
import { getAt, parsePointer } from '../pointer.js';
import type { PreparedCall, PreparingConnectorAdapter } from './types.js';

export interface SqlClient {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  end(): Promise<void>;
}

/** Where to connect, after the guard has checked and pinned the address. */
export interface SqlTarget {
  /** The pinned address to connect to. */
  readonly address: string;
  /** The name the server's certificate is checked against. */
  readonly hostname: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: SecretValue;
  readonly tls: boolean;
  readonly timeoutMs: number;
}

export type SqlClientFactory = (target: SqlTarget) => Promise<SqlClient>;

export interface SqlDialect {
  readonly kind: string;
  /** URL schemes of a connection address. */
  readonly schemes: readonly string[];
  readonly defaultPort: number;
  /** Finds the numbers of the parameters a statement uses. */
  readonly parameter: RegExp;
  /** How a read may begin. */
  readonly readStart: RegExp;
  begin(readOnly: boolean, timeoutMs: number): readonly string[];
  readonly commit: string;
  readonly rollback: string;
  limited(sql: string, rows: number): string;
}

export const POSTGRES: SqlDialect = Object.freeze({
  kind: 'postgres',
  schemes: ['postgres', 'postgresql'],
  defaultPort: 5432,
  parameter: /\$(\d+)/g,
  readStart: /^\s*(select|with)\b/i,
  begin: (readOnly: boolean, timeoutMs: number) => [readOnly ? 'BEGIN TRANSACTION READ ONLY' : 'BEGIN', `SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`],
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
  limited: (sql: string, rows: number) => `SELECT * FROM (${sql}) AS ameen_rows LIMIT ${Math.trunc(rows)}`,
});

/** SQL Server has no read-only transaction: a read is held to one `SELECT`, and to what the database account may do. */
export const SQL_SERVER: SqlDialect = Object.freeze({
  kind: 'sqlserver',
  schemes: ['sqlserver', 'mssql'],
  defaultPort: 1433,
  parameter: /@p(\d+)/g,
  readStart: /^\s*select\b/i,
  begin: (_readOnly: boolean, timeoutMs: number) => [`SET LOCK_TIMEOUT ${Math.trunc(timeoutMs)}`, 'BEGIN TRANSACTION'],
  commit: 'COMMIT TRANSACTION',
  rollback: 'ROLLBACK TRANSACTION',
  limited: (sql: string, rows: number) => `SELECT TOP (${Math.trunc(rows)}) * FROM (${sql}) AS ameen_rows`,
});

export interface SqlOptions {
  readonly dialect: SqlDialect;
  readonly connect: SqlClientFactory;
  readonly outbound: Outbound;
  readonly secrets: SecretsPort | undefined;
  readonly maxRows: number;
  readonly clock: { now(): number };
}

interface Statement {
  readonly sql: string;
  /** Where each parameter's value comes from in the call's parameters; `$idempotencyKey` is the call's key. */
  readonly params: readonly (readonly string[] | '$idempotencyKey')[];
  readonly access: ActionAccess;
  readonly maxRows: number;
}

const MAX_SQL_CHARS = 8000;

function readStatement(dialect: SqlDialect, connector: ConnectorDef, name: string, maxRows: number): Statement {
  const declared = own(own(connector.settings, 'queries'), name);
  if (!isRecord(declared)) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
  const { sql, params = [], access = 'read', maxRows: rows = maxRows } = declared;
  // One statement, without comments: nothing in it can hide a second one.
  if (typeof sql !== 'string' || sql.length > MAX_SQL_CHARS || sql.trim() === '' || /;|--|\/\*/.test(sql)) throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  if ((access !== 'read' && access !== 'write') || !Array.isArray(params) || params.length > 64) throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > maxRows) throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  if (access === 'read' && !dialect.readStart.test(sql)) throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  const used = [...sql.matchAll(dialect.parameter)].map((match) => Number(match[1]));
  if (Math.max(0, ...used) !== params.length || used.includes(0)) throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  try {
    return { sql, access, maxRows: rows, params: params.map((pointer: unknown) => (pointer === '$idempotencyKey' ? pointer : parsePointer(pointer))) };
  } catch {
    throw fail(ErrorCodes.BINDING_MISSING, 'statement_invalid');
  }
}

/** The values of a statement's parameters. Only single values: a list or an object is not something a column compares with. */
function valuesOf(statement: Statement, call: ConnectorCall): unknown[] {
  return statement.params.map((source) => {
    const value = source === '$idempotencyKey' ? call.idempotencyKey : getAt(call.params, source);
    if (value === undefined || value === null) return null;
    if (typeof value === 'object' || (typeof value === 'number' && !Number.isFinite(value))) throw invalid('parameter_not_scalar');
    return value;
  });
}

/** A value of a row as JSON. What JSON cannot say is said as text; bytes are not returned at all. */
function toJson(value: unknown, depth = 0): JsonValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Uint8Array || depth > 8) return null;
  if (Array.isArray(value)) return value.map((item) => toJson(item, depth + 1));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '__proto__').map(([key, item]) => [key, toJson(item, depth + 1)]));
  return String(value);
}

/** What a database error means, by its code alone. The message of a database can repeat values, so it is never passed on. */
function failureOf(error: unknown): Error {
  if (isPlatformError(error)) return error;
  const code = String((error as { code?: unknown } | undefined)?.code ?? '');
  if (code === '57014') return fail(ErrorCodes.TIMEOUT, 'statement_timeout');
  if (code === '25006' || code === '42501') return fail(ErrorCodes.FORBIDDEN, 'statement_not_permitted');
  if (code.startsWith('23')) return fail(ErrorCodes.CONFLICT, 'constraint_violated');
  if (code.startsWith('22')) return fail(ErrorCodes.VALIDATION_FAILED, 'value_not_accepted');
  return fail(ErrorCodes.UNAVAILABLE, 'query_failed');
}

async function target(options: SqlOptions, scope: TenantScope, connector: ConnectorDef, timeoutMs: number): Promise<SqlTarget> {
  if (connector.credentialRef === undefined || !options.secrets) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'no_connection_secret');
  let secret: SecretValue;
  try {
    secret = await options.secrets.resolve(scope, connector.credentialRef);
  } catch {
    throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_unresolved');
  }
  // The secret is the whole connection address. It is taken apart here; no part of it is put in an error.
  const text = secret.reveal();
  const url = URL.canParse(text) ? new URL(text) : undefined;
  const scheme = url?.protocol.slice(0, -1) ?? '';
  if (!url || !options.dialect.schemes.includes(scheme) || url.hostname === '') throw fail(ErrorCodes.CREDENTIAL_MISSING, 'connection_secret_malformed');
  const part = (text: string): string | undefined => {
    try {
      return decodeURIComponent(text);
    } catch {
      return undefined;
    }
  };
  const [user, password, database] = [part(url.username), part(url.password), part(url.pathname.replace(/^\//, ''))];
  // Every part is named by the secret. A driver that is left to fill a gap fills it from its own surroundings: the platform's account, not the tenant's.
  if (!user || !password || !database) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'connection_secret_incomplete');
  const port = url.port === '' ? options.dialect.defaultPort : Number(url.port);
  const tls = url.searchParams.get('sslmode') !== 'disable';
  const pinned = await options.outbound.checkHost(tenantIdOf(scope), options.dialect.kind, url.hostname, port, !tls);
  return { address: pinned.address, hostname: pinned.hostname, port, database, user, password: new SecretValue(password), tls, timeoutMs };
}

async function run(options: SqlOptions, statement: Statement, values: readonly unknown[], where: SqlTarget, signal: AbortSignal | undefined): Promise<JsonValue> {
  const { dialect } = options;
  let client: SqlClient;
  try {
    client = await options.connect(where);
  } catch (error) {
    throw isPlatformError(error) ? error : fail(ErrorCodes.UNAVAILABLE, 'connection_failed');
  }
  const cut = (): void => void client.end().catch(() => undefined);
  signal?.addEventListener('abort', cut, { once: true });
  const readOnly = statement.access === 'read';
  try {
    if (signal?.aborted) throw fail(ErrorCodes.TIMEOUT, 'aborted');
    for (const opening of dialect.begin(readOnly, where.timeoutMs)) await client.query(opening);
    const { rows } = await client.query(readOnly ? dialect.limited(statement.sql, statement.maxRows + 1) : statement.sql, values);
    await client.query(dialect.commit);
    const kept = (Array.isArray(rows) ? rows : []).slice(0, statement.maxRows);
    return { rows: kept.map((row) => toJson(row)), truncated: (rows?.length ?? 0) > statement.maxRows };
  } catch (error) {
    await client.query(dialect.rollback).catch(() => undefined);
    throw signal?.aborted ? fail(ErrorCodes.TIMEOUT, 'aborted') : failureOf(error);
  } finally {
    signal?.removeEventListener('abort', cut);
    await client.end().catch(() => undefined);
  }
}

export function createSqlAdapter(options: SqlOptions): PreparingConnectorAdapter {
  const { dialect } = options;
  async function prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> {
    const statement = readStatement(dialect, connector, call.operation, options.maxRows);
    if (statement.access === 'write' && call.access !== 'write') throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
    if (statement.access === 'write' && connector.readOnly) throw fail(ErrorCodes.FORBIDDEN, 'connector_read_only');
    const values = valuesOf(statement, call);
    const where = await target(options, scope, connector, call.timeoutMs);
    return {
      async send(signal) {
        const data = (await run(options, statement, values, where, signal)) as { rows: JsonValue; truncated: boolean };
        return { data, truncated: data.truncated };
      },
    };
  }
  return {
    kind: dialect.kind,
    supportsWrite: true,
    prepare,
    invoke: async (scope, connector, call) => (await prepare(scope, connector, call)).send(call.signal),
    async discover(_scope, connector) {
      const queries = own(connector.settings, 'queries');
      return Object.keys(isRecord(queries) ? queries : {}).map((name) => ({ name, access: readStatement(dialect, connector, name, options.maxRows).access, inputs: [], outputs: [] }));
    },
    async health(scope, connector) {
      const started = options.clock.now();
      let ok = true;
      try {
        const client = await options.connect(await target(options, scope, connector, 5000));
        await client.query('SELECT 1').finally(() => client.end().catch(() => undefined));
      } catch {
        ok = false;
      }
      return { ok, latencyMs: Math.max(0, options.clock.now() - started), checkedAt: iso(options.clock.now()) };
    },
  };
}
