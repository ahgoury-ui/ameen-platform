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
    const password = target.password.reveal();
    // The driver fills whatever it is not given from PG* variables of the process and from a password file,
    // which are the platform's own. So nothing is left out, and what cannot be given is taken away below.
    if (target.address === '' || target.user === '' || target.database === '' || password === '' || !Number.isInteger(target.port) || target.port < 1) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'connection_incomplete');
    const client = new driver.Client({
      host: target.address,
      port: target.port,
      database: target.database,
      user: target.user,
      password,
      client_encoding: 'UTF8',
      sslnegotiation: 'postgres',
      // A certificate names a host; for an address written as a number there is no name to ask for.
      ssl: target.tls ? (ipFamily(target.hostname) ? {} : { servername: target.hostname }) : false,
      statement_timeout: target.timeoutMs,
      connectionTimeoutMillis: Math.min(target.timeoutMs, 10_000),
      application_name: 'ameen-action-gateway',
    });
    // Start-up options and replication mode have no value that means "none" to the driver: it reads PGOPTIONS and PGREPLICATION instead.
    const inner = client as unknown as { connectionParameters?: { options?: unknown; replication?: unknown }; replication?: unknown };
    // Should a later version of the driver keep them elsewhere, connecting is refused rather than done with whatever it read.
    if (typeof inner.connectionParameters !== 'object' || inner.connectionParameters === null) throw fail(ErrorCodes.UNAVAILABLE, 'driver_unsupported');
    inner.connectionParameters.options = undefined;
    inner.connectionParameters.replication = undefined;
    inner.replication = undefined;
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
