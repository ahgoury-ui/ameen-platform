import { ErrorCodes, PlatformError, type ErrorCode } from '@ameen/kernel';
import type pg from 'pg';

export type Driver = typeof pg;

/**
 * Loads the PostgreSQL driver when a PostgreSQL store is first used. It is an optional dependency:
 * the other adapters run where it is not installed.
 */
export async function loadDriver(): Promise<Driver> {
  try {
    return (await import('pg')).default;
  } catch (cause) {
    throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the PostgreSQL driver "pg" is not installed; it is an optional dependency of @ameen/store', { cause });
  }
}

const BIGINT = 20;

/** Connection settings shared by the pool and the listener. Every bigint stored here is a safe integer. */
export function connectionConfig(driver: Driver, connectionString: string, applicationName: string): pg.ClientConfig {
  return {
    connectionString,
    application_name: applicationName,
    keepAlive: true,
    connectionTimeoutMillis: 10_000,
    types: {
      getTypeParser: ((oid: number, format?: 'text' | 'binary') => (oid === BIGINT ? Number : driver.types.getTypeParser(oid, format as 'text'))) as pg.CustomTypesConfig['getTypeParser'],
    },
  };
}

const NETWORK = /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|EADDRINUSE|EADDRNOTAVAIL|ENETUNREACH|EHOSTUNREACH)$/;

function codeOf(error: { code?: unknown; message?: unknown }): readonly [ErrorCode, string] {
  const state = typeof error.code === 'string' ? error.code : '';
  if (NETWORK.test(state) || /^(08|53|57P|40|55P03|28|3D)/.test(state)) return [ErrorCodes.UNAVAILABLE, 'the database cannot serve the request now'];
  if (state === '' && /connection|timeout (exceeded|expired)/i.test(String(error.message))) return [ErrorCodes.UNAVAILABLE, 'the connection to the database was lost'];
  if (state === '57014') return [ErrorCodes.TIMEOUT, 'the database took too long'];
  if (state === '42501') return [ErrorCodes.FORBIDDEN, 'the database role may not do this'];
  if (state === '42P01' || state === '3F000' || state === '42883') return [ErrorCodes.UNAVAILABLE, 'the database is not migrated: run npm run migrate'];
  if (state === '23505') return [ErrorCodes.CONFLICT, 'the row already exists'];
  return [ErrorCodes.INTERNAL, 'the database refused a statement'];
}

/** Maps a driver failure to a catalogue code. The driver's own message stays in the cause, for logs. */
export function translate(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  const [code, detail] = codeOf((error ?? {}) as { code?: unknown });
  return new PlatformError(code, `${detail}${error instanceof Error ? `: ${error.message}` : ''}`, { cause: error });
}
