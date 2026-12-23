import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ErrorCodes, platformScope, systemClock, tenantScope } from '@ameen/kernel';
import { eventually, refused } from '../src/conformance/harness.js';
import { SqliteStore } from '../src/index.js';
import { SqliteDatabase } from '../src/sqlite/database.js';
import { temporaryDirectory } from './helpers.js';

const directory = temporaryDirectory();
after(directory.remove);
const a = tenantScope('tenant-a');
const root = platformScope();

/** Runs tests/sqlite-worker.ts as another process on the same file. */
function otherProcess(path: string, worker: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const args = ['--conditions=ameen-source', '--no-warnings', '--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'sqlite-worker.ts'), path, worker];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(JSON.parse(output) as string[]) : reject(new Error(`worker ${worker} ended with ${code}`))));
  });
}

test('sqlite: two processes on one file count, append and lease without losing or doubling anything', async () => {
  const path = join(directory.path, 'shared.db');
  const store = new SqliteStore({ path, durable: false, pollMs: 20 });
  await store.platform.migrate(root);
  const ids = await Promise.all(Array.from({ length: 40 }, (_, n) => store.storage.jobs.enqueue(a, { queue: 'q', payload: { n } })));
  const heard: number[] = [];
  const stop = await store.storage.events.subscribe(a, 's', (event) => heard.push(event.sequence));
  const leased = await Promise.all([otherProcess(path, 'one'), otherProcess(path, 'two')]);
  assert.deepEqual(leased.flat().sort(), [...ids].sort());
  assert.equal((await store.storage.kv.get(a, 'n', 'count'))?.value, 100);
  await eventually(() => heard.length === 100, 'appends of other processes are heard');
  assert.deepEqual(heard, Array.from({ length: 100 }, (_, index) => index + 1));
  await stop();
  await store.platform.close(root);
});

test('sqlite: a file that is not migrated serves nothing, and says what to do', async () => {
  const store = new SqliteStore({ path: join(directory.path, 'empty.db') });
  await refused(store.platform.ready(root), ErrorCodes.UNAVAILABLE);
  await refused(store.storage.kv.get(a, 'n', 'k'), ErrorCodes.UNAVAILABLE);
  assert.deepEqual(await store.platform.migrate(root), ['0001_initial']);
  await store.platform.ready(root);
  await store.platform.close(root);
});

test('sqlite: commits wait for the disk by default', async () => {
  const settings = { path: join(directory.path, 'durable.db'), clock: systemClock, pollMs: 1000 };
  for (const [durable, level] of [[true, 2], [false, 0]] as const) {
    const database = new SqliteDatabase({ ...settings, durable });
    assert.deepEqual((await database.platform('read', (tx) => tx.all<{ synchronous: number }>('PRAGMA synchronous', []))).map((row) => row.synchronous), [level]);
    await database.close();
  }
});
