/**
 * The PostgreSQL driver fills whatever it is not given from PG* variables of the process and from
 * a password file. Those belong to the platform, not to a tenant's connector, so the factory gives
 * the driver everything and takes away what it cannot give. A listener on this machine plays the
 * server's first two messages and records what a client sends; it is not a database.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import { test } from 'node:test';
import { SecretValue } from '@ameen/kernel';
import { createPgClientFactory, type SqlTarget } from '../src/index.js';

const PLATFORM: Readonly<Record<string, string>> = {
  PGHOST: 'platform-db.internal', PGPORT: '1', PGUSER: 'platform_owner', PGPASSWORD: 'platform-db-password', PGDATABASE: 'platform', PGOPTIONS: '-c role=platform_owner',
  PGREPLICATION: 'database', PGAPPNAME: 'platform-store', PGSSLMODE: 'require', PGSSLNEGOTIATION: 'direct', PGCLIENT_ENCODING: 'LATIN1', PGCONNECT_TIMEOUT: '1', PGPASSFILE: 'D:\\\\no\\\\such\\\\pgpass',
};

interface Heard {
  readonly server: Server;
  readonly port: number;
  connections: number;
  /** The start-up message of each connection, as names and values, and the code it began with. */
  readonly startups: { readonly protocol: number; readonly settings: Record<string, string> }[];
  readonly passwords: string[];
}

function readStartup(data: Buffer): Heard['startups'][number] {
  const fields = data.subarray(8, data.readInt32BE(0)).toString('utf8').split('\0').filter((text) => text !== '');
  const settings: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) settings[fields[index] as string] = fields[index + 1] as string;
  return { protocol: data.readInt32BE(4), settings };
}

async function listen(): Promise<Heard> {
  const heard: Heard = { server: createServer(), port: 0, connections: 0, startups: [], passwords: [] };
  heard.server.on('connection', (socket) => {
    heard.connections += 1;
    let messages = 0;
    socket.on('error', () => undefined);
    socket.on('data', (data: Buffer) => {
      messages += 1;
      if (messages === 1) {
        heard.startups.push(readStartup(data));
        // AuthenticationCleartextPassword: the client answers with the password it would use.
        const ask = Buffer.alloc(9);
        ask.write('R', 0);
        ask.writeInt32BE(8, 1);
        ask.writeInt32BE(3, 5);
        socket.write(ask);
        return;
      }
      if (data.toString('latin1', 0, 1) === 'p') heard.passwords.push(data.subarray(5, data.indexOf(0, 5)).toString('utf8'));
      socket.destroy();
    });
  });
  await new Promise<void>((resolve) => heard.server.listen(0, '127.0.0.1', resolve));
  return { ...heard, port: (heard.server.address() as { port: number }).port, get connections() { return heard.connections; } };
}

const installed = await import('pg').then(() => true, () => false);
if (!installed) console.log('action gateway: the PostgreSQL driver test is skipped: the optional package "pg" is not installed');

test('the driver is given every part of the connection and reads none from the process around it', { skip: installed ? false : 'the optional package "pg" is not installed' }, async (t) => {
  const before = { ...process.env };
  Object.assign(process.env, PLATFORM);
  const heard = await listen();
  t.after(() => {
    for (const name of Object.keys(PLATFORM)) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
    return new Promise((resolve) => heard.server.close(() => resolve(undefined)));
  });
  const target: SqlTarget = { address: '127.0.0.1', hostname: '127.0.0.1', port: heard.port, database: 'orders', user: 'orders_app', password: new SecretValue('tenant-own-password'), tls: false, timeoutMs: 2000 };
  const connect = createPgClientFactory();

  // The listener hangs up after the password, so connecting fails; what it was sent is what matters.
  await assert.rejects(connect(target), (error: { code?: string; message?: string }) => error.code === 'unavailable' && !/tenant-own-password|orders_app/.test(String(error.message)));
  assert.equal(heard.startups.length, 1, 'it went to the address it was given, not to PGHOST, and in the clear as it was told, not as PGSSLMODE says');
  const [startup] = heard.startups;
  assert.equal(startup?.protocol, 196608, 'a start-up message, not a request for TLS');
  assert.deepEqual(startup?.settings, { user: 'orders_app', database: 'orders', application_name: 'ameen-action-gateway', statement_timeout: '2000', client_encoding: 'UTF8' });
  assert.deepEqual(heard.passwords, ['tenant-own-password']);

  // Whatever is missing is refused here. The driver would have taken it from the variables above.
  const gaps: readonly Partial<SqlTarget>[] = [{ password: new SecretValue('') }, { database: '' }, { user: '' }, { address: '' }, { port: 0 }];
  for (const gap of gaps) {
    await assert.rejects(connect({ ...target, ...gap }), { code: 'credential_missing' }, Object.keys(gap).join());
  }
  assert.equal(heard.connections, 1, 'nothing was connected to for any of them');
  assert.equal(JSON.stringify([heard.startups, heard.passwords]).includes('platform'), false, 'nothing of the platform reached the listener');
});
