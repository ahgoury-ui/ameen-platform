import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { ErrorCodes } from '@ameen/kernel';
import { translate } from '../src/postgres/driver.js';

/** Runs code in a process where the database drivers cannot be loaded, as if they were not installed. */
function withoutDrivers(code: string): { status: number | null; output: string } {
  const block = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (/^(pg|node:sqlite)$/.test(specifier)) throw new Error('driver not installed: ' + specifier);
      return next(specifier, context);
    } });`;
  const entry = pathToFileURL(join(import.meta.dirname, '../src/index.ts')).href;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--import', `data:text/javascript,${encodeURIComponent(block)}`, '--input-type=module', '--eval',
      `import { MemoryStore, PostgresStore } from ${JSON.stringify(entry)}; import { tenantScope } from '@ameen/kernel'; const scope = tenantScope('t'); ${code}`],
    { encoding: 'utf8', cwd: join(import.meta.dirname, '..') },
  );
  return { status, output: stdout + stderr };
}

test('the memory store runs with no database driver installed', () => {
  const { status, output } = withoutDrivers("const s = new MemoryStore(); await s.storage.kv.set(scope, 'n', 'k', 1); console.log((await s.storage.kv.get(scope, 'n', 'k')).value);");
  assert.equal(status, 0, output);
  assert.equal(output.trim(), '1');
});

test('the PostgreSQL store without its driver is unavailable, and says why', () => {
  const { status, output } = withoutDrivers("const s = new PostgresStore({ url: 'postgres://x' }); await s.storage.kv.get(scope, 'n', 'k').catch((e) => console.log(e.code, e.message));");
  assert.equal(status, 0, output);
  assert.match(output, /^unavailable .*not installed/);
});

const driver = await import('pg').then((module) => module.default, () => undefined);
test('a connection that cannot be made is unavailable, which is worth another try', { skip: driver ? false : 'the optional package "pg" is not installed' }, async (t) => {
  const code = (error: unknown): string => translate(error).code;
  // The driver's own words for it, which carry no code: this server accepts and says nothing.
  const sockets: Socket[] = [];
  const server = createServer((socket) => void sockets.push(socket.on('error', () => undefined))).listen(0, '127.0.0.1');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const settings = { host: '127.0.0.1', port: (server.address() as AddressInfo).port, user: 'x', database: 'x', connectionTimeoutMillis: 50 };
  const client = new (driver as NonNullable<typeof driver>).Client(settings);
  client.on('error', () => undefined);
  const pool = new (driver as NonNullable<typeof driver>).Pool(settings);
  for (const connect of [() => client.connect(), () => pool.connect()]) assert.equal(await connect().then(() => 'connected', code), ErrorCodes.UNAVAILABLE);
  // Every local port is taken for a moment.
  for (const name of ['EADDRINUSE', 'EADDRNOTAVAIL', 'ECONNREFUSED']) assert.equal(code(Object.assign(new Error(`connect ${name}`), { code: name })), ErrorCodes.UNAVAILABLE);
});
