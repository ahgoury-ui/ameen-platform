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
  assert.deepEqual(await store.platform.migrate(root), ['0001_initial', '0002_erasures']);
  await store.platform.ready(root);
  await store.platform.close(root);
});

test('sqlite: commits wait for the disk by default', async () => {
  const settings = { path: join(directory.path, 'durable.db'), clock: systemClock, pollMs: 1000, room: { calls: 10, perTenant: 10 } };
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

/** Appends that all wait in the store's queue when it is closed. */
async function closeWithQueue(name: string, calls: number, options: { durable: boolean; drainTimeoutMs: number }): Promise<{ done: number; late: number; ms: number; ticks: number; stored: number }> {
  const path = join(directory.path, name);
  const store = new SqliteStore({ path, tenantShare: 1, ...options });
  await store.platform.migrate(root);
  let [ticks, late, over] = [0, 0, false];
  const appends = Array.from({ length: calls }, () => store.storage.events.append(a, 's', [{ type: 'e', data: {} }]).then(() => void (late += over ? 1 : 0)));
  const settled = Promise.allSettled(appends);
  // The queue is being worked off, however long this machine took to begin with it.
  await Promise.race(appends);
  const timer = setInterval(() => (ticks += 1), 20);
  const started = performance.now();
  const closing = store.platform.close(root);
  // As long as the store waits, and begun just after it: however late both are, this one is told after the store is.
  const end = setTimeout(() => (over = true), options.drainTimeoutMs);
  await closing;
  const ms = performance.now() - started;
  clearInterval(timer);
  clearTimeout(end);
  const results = await settled;
  for (const result of results) if (result.status === 'rejected') assert.equal(result.reason.code, ErrorCodes.UNAVAILABLE);
  const again = new SqliteStore({ path });
  const { last } = await again.storage.events.bounds(a, 's');
  await again.platform.close(root);
  return { done: results.filter((result) => result.status === 'fulfilled').length, late, ms, ticks, stored: last };
}

test('sqlite: the time that close is given holds for calls in the queue too, and the one in progress finishes', async () => {
  const slow = await closeWithQueue('slow.db', 1_000, { durable: true, drainTimeoutMs: 100 });
  assert.ok(slow.ticks >= 1, 'timers fire while the queue is worked off');
  const fast = await closeWithQueue('fast.db', 4_900, { durable: false, drainTimeoutMs: 30 });
  for (const [calls, { done, late, ms, stored }] of [[1_000, slow], [4_900, fast]] as const) {
    assert.ok(done > 0 && done < calls && ms < 5_000, `${done} calls in ${ms} ms`);
    assert.ok(late <= 1, `${late} calls were still done when the time was over`);
    assert.equal(stored, done, 'what was refused did not happen, and the rest did');
  }
});

test('sqlite: a transaction of several long statements lets timers fire after each, also before it commits', async () => {
  const database = new SqliteDatabase({ path: join(directory.path, 'long.db'), clock: systemClock, pollMs: 1000, durable: false, room: { calls: 10, perTenant: 10 } });
  const counting = 'WITH RECURSIVE c (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < $1) SELECT count(*) AS n FROM c';
  // So many rows that one statement takes long enough for the timer to be due, however fast this machine is.
  const rows = await database.platform('read', async (tx) => {
    for (let count = 1_000; ; count *= 2) {
      const times: number[] = [];
      for (let run = 0; run < 3; run += 1) {
        const started = performance.now();
        await tx.all(counting, [count]);
        times.push(performance.now() - started);
      }
      // The shortest: a pause of the machine can make any one of them long.
      if (Math.min(...times) >= 30) return count;
    }
  });
  const log: string[] = [];
  const timer = setInterval(() => log.push('tick'), 1);
  await database.platform('read', async (tx) => {
    log.push('begun');
    await tx.all(counting, [rows]);
    log.push('1');
    await tx.all(counting, [rows]);
    log.push('2');
    await tx.run(counting, [rows]);
    log.push('3');
  });
  log.push('committed');
  clearInterval(timer);
  await database.close(false);
  assert.equal(log.slice(log.indexOf('1')).join(' ').replaceAll(/(tick ?)+/g, 'tick '), '1 tick 2 tick 3 tick committed');
});

test('sqlite: when one of several migrations fails, those before it stay applied', async () => {
  const [one, broken, fixed] = [['0001_a', 'CREATE TABLE a (x INTEGER)'], ['0002_b', 'CREATE TABLE b (x INTEGER); CREATE TABLE a (x INTEGER)'], ['0002_b', 'CREATE TABLE b (x INTEGER)']]
    .map(([version, sql]) => parseMigration(`${version}.sql`, `-- phase: expand\n${sql};`, 'sqlite')) as [Migration, Migration, Migration];
  const open = (migrations: Migration[]): SqliteDatabase => new SqliteDatabase({ path: join(directory.path, 'steps.db'), clock: systemClock, pollMs: 1000, durable: false, room: { calls: 10, perTenant: 10 }, migrations });
  const first = open([one, broken]);
  await assert.rejects(first.migrate(), { code: ErrorCodes.INTERNAL, message: /^migration 0002_b, statement 2: .*already exists/, details: { migration: '0002_b', statement: 2 } });
  await first.close(false);
  const second = open([one, fixed]);
  await refused(second.ready(), ErrorCodes.UNAVAILABLE);
  assert.deepEqual(await second.migrate(), ['0002_b']);
  await second.ready();
  await second.close(false);
});
