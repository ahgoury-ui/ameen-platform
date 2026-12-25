/**
 * The PostgreSQL driver behind the SQL connector's factory. "pg" is an optional dependency and is
 * loaded when a PostgreSQL connector is first used: everything else runs where it is not installed.
 */
import { ErrorCodes } from '@ameen/kernel';
import { fail } from '../common.js';
import { ipFamily } from '../outbound/addresses.js';
import type { SqlClientFactory } from './sql.js';

/** Connects with the driver "pg" to the pinned address, checking the certificate against the host's name. */
export function createPgClientFactory(): SqlClientFactory {
  return async (target) => {
    let driver: typeof import('pg').default;
    try {
      driver = (await import('pg')).default;
    } catch {
      throw fail(ErrorCodes.UNAVAILABLE, 'driver_missing');
    }
    const client = new driver.Client({
      host: target.address,
      port: target.port,
      database: target.database,
      user: target.user,
      password: target.password.reveal(),
      // A certificate names a host; for an address written as a number there is no name to ask for.
      ssl: target.tls ? (ipFamily(target.hostname) ? {} : { servername: target.hostname }) : false,
      statement_timeout: target.timeoutMs,
      connectionTimeoutMillis: Math.min(target.timeoutMs, 10_000),
      application_name: 'ameen-action-gateway',
    });
    try {
      await client.connect();
    } catch {
      // A driver's connection error can name the user and the host. Neither goes further.
      await client.end().catch(() => undefined);
      throw fail(ErrorCodes.UNAVAILABLE, 'connection_failed');
    }
    return {
      query: async (text, values) => ({ rows: (await client.query(text, values === undefined ? undefined : [...values])).rows as Record<string, unknown>[] }),
      end: () => client.end(),
    };
  };
}
