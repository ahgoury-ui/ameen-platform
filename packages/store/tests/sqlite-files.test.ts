import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { ErrorCodes, createManualClock, platformScope, systemClock, tenantScope } from '@ameen/kernel';
import { eventually, refused } from '../src/conformance/harness.js';
import { SqliteStore } from '../src/index.js';
import { parseMigration, type Migration } from '../src/sql/migrations.js';
import { SqliteDatabase } from '../src/sqlite/database.js';
import { endsAfterClose, runWorker, temporaryDirectory } from './helpers.js';

const directory = temporaryDirectory();
after(directory.remove);
const a = tenantScope('tenant-a');
const root = platformScope();
const quietFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const otherProcess = async (path: string, worker: string): Promise<string[]> => JSON.parse(await runWorker('sqlite-worker.ts', [path, worker])) as string[];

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
    await database.close(false);
  }
});

const count = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return (db.prepare('SELECT count(*) AS n FROM kv').get() as { n: number }).n;
  } finally {
    db.close();
  }
};

test('sqlite: a process that closes its store ends', async () => {
  await endsAfterClose('sqlite', join(directory.path, 'exit.db'));
});

test('sqlite: expired entries leave the file, by a read of the key and by the sweep, which stops with the store', async () => {
  const path = join(directory.path, 'expiry.db');
  const clock = createManualClock(1_000_000);
  const errors: unknown[] = [];
  const quiet = new SqliteStore({ path, clock, durable: false });
  await quiet.platform.migrate(root);
  await quiet.storage.kv.set(a, 'n', 'kept', 1);
  await quiet.storage.kv.set(a, 'n', 'read', 1, { ttlMs: 10 });
  clock.advance(10);
  assert.equal(count(path), 2);
  assert.equal(await quiet.storage.kv.get(a, 'n', 'read'), undefined);
  assert.equal(count(path), 1);
  for (let n = 0; n < 1100; n += 1) await quiet.storage.kv.set(tenantScope(`t${n % 7}`), 'n', `k${n}`, n, { ttlMs: 10 });
  clock.advance(10);
  await quiet.platform.close(root);
  assert.equal(count(path), 1101);
  const sweeping = new SqliteStore({ path, clock, durable: false, sweepMs: 20, onError: (error) => errors.push(error) });
  await sweeping.platform.ready(root);
  await eventually(() => count(path) === 1, 'only the entry without an end is left');
  await sweeping.platform.close(root);
  await quietFor(100);
  assert.deepEqual(errors, []);
});

test('sqlite: closing gives up on a call that waits for another process, after the time it was given', async () => {
  const path = join(directory.path, 'stuck.db');
  const store = new SqliteStore({ path, durable: false, drainTimeoutMs: 100 });
  await store.platform.migrate(root);
  const other = new DatabaseSync(path);
  other.exec('BEGIN IMMEDIATE');
  const writes = [1, 2, 3].map((n) => refused(store.storage.kv.set(a, 'n', `k${n}`, n), ErrorCodes.UNAVAILABLE));
  const started = performance.now();
  await store.platform.close(root);
  await Promise.all(writes);
  assert.ok(performance.now() - started < 10_000, 'sooner than the wait for the lock would have ended');
  other.exec('ROLLBACK');
  other.close();
  assert.equal(count(path), 0, 'a call that was given up does nothing later');
});

test('sqlite: when one of several migrations fails, those before it stay applied', async () => {
  const [one, broken, fixed] = [['0001_a', 'CREATE TABLE a (x INTEGER)'], ['0002_b', 'CREATE TABLE b (x INTEGER); CREATE TABLE a (x INTEGER)'], ['0002_b', 'CREATE TABLE b (x INTEGER)']]
    .map(([version, sql]) => parseMigration(`${version}.sql`, `-- phase: expand\n${sql};`, 'sqlite')) as [Migration, Migration, Migration];
  const open = (migrations: Migration[]): SqliteDatabase => new SqliteDatabase({ path: join(directory.path, 'steps.db'), clock: systemClock, pollMs: 1000, durable: false, migrations });
  const first = open([one, broken]);
  await assert.rejects(first.migrate(), /already exists/);
  await first.close(false);
  const second = open([one, fixed]);
  await refused(second.ready(), ErrorCodes.UNAVAILABLE);
  assert.deepEqual(await second.migrate(), ['0002_b']);
  await second.ready();
  await second.close(false);
});
