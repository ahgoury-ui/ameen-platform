import assert from 'node:assert/strict';
import { stat } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { ErrorCodes } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { SerialQueue } from '../src/front/queue.js';
import { WaitingRoom, roomOf, type Room } from '../src/front/waiting.js';

const room = (calls: number, perTenant = calls): Room => ({ calls, perTenant });

/*
 * What the process has done since it last came round counts for all queues together. After a test
 * that took its time, the first piece of work of the next one would have to wait. So each begins afresh.
 */
beforeEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

/** Work that ends when the test says so. */
function gate(): { work: () => Promise<string>; open(): void } {
  let open = (): void => {};
  const opened = new Promise<string>((resolve) => (open = () => resolve('done')));
  return { work: () => opened, open: () => open() };
}

test('work runs one piece at a time in the order given, and a failure stops only its own caller', async () => {
  const queue = new SerialQueue(room(100));
  const log: string[] = [];
  const work = (name: string, fails = false) => async (): Promise<string> => {
    log.push(`${name} starts`);
    await new Promise((resolve) => setTimeout(resolve, 2));
    log.push(`${name} ends`);
    if (fails) throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([queue.run('t', work('a')), queue.run('t', work('b', true)), queue.run('t', work('c'))]);
  assert.deepEqual(results.map((result) => (result.status === 'fulfilled' ? result.value : String(result.reason))), ['a', 'Error: b', 'c']);
  assert.deepEqual(log, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  await assert.rejects(queue.run('t', () => { throw new Error('at once'); }), /at once/);
  assert.equal(await queue.run('t', work('d')), 'd');
});

test('as many may wait as it was told, besides the one that runs', async () => {
  const queue = new SerialQueue(room(2));
  const first = gate();
  const accepted = [queue.run('t', first.work), queue.run('t', async () => 'second'), queue.run('t', async () => 'third')];
  await refused(queue.run('t', async () => 'fourth'), ErrorCodes.UNAVAILABLE);
  first.open();
  assert.deepEqual(await Promise.all(accepted), ['done', 'second', 'third']);
  assert.equal(await queue.run('t', async () => 'fifth'), 'fifth');
});

test('closing by force refuses what has not started at once, and waits for the piece in progress', async () => {
  const queue = new SerialQueue(room(10));
  const first = gate();
  const running = queue.run('t', first.work);
  let started = false;
  const waiting = queue.run('t', async () => (started = true));
  let closed = false;
  const closing = queue.close(true).then(() => (closed = true));
  await refused(waiting, ErrorCodes.UNAVAILABLE);
  assert.equal(closed, false);
  first.open();
  assert.equal(await running, 'done');
  await closing;
  assert.equal(started, false);
  await refused(queue.run('t', async () => 1), ErrorCodes.UNAVAILABLE);
});

test('closing without force does what is waiting first', async () => {
  const queue = new SerialQueue(room(10));
  const work = [1, 2, 3].map((n) => queue.run('t', async () => n));
  await queue.close(false);
  assert.deepEqual(await Promise.all(work), [1, 2, 3]);
  await refused(queue.run('t', async () => 1), ErrorCodes.UNAVAILABLE);
});

test('tenants take turns, each in its own order, and each may fill its share only', () => {
  const waiting = new WaitingRoom<string>(room(6, 3));
  for (const name of ['a1', 'a2', 'a3']) waiting.add('a', name);
  assert.throws(() => waiting.add('a', 'a4'), { code: ErrorCodes.UNAVAILABLE, message: /3 calls of this tenant/ });
  for (const name of ['b1', 'b2']) waiting.add('b', name);
  waiting.add('c', 'c1');
  assert.throws(() => waiting.add('c', 'c2'), { code: ErrorCodes.UNAVAILABLE, message: /6 calls are already/ });
  waiting.delete('b', 'b1');
  waiting.delete('b', 'b1');
  assert.equal(waiting.size, 5);
  waiting.add('c', 'c2');
  assert.deepEqual(Array.from({ length: 7 }, () => waiting.next()), ['a1', 'b2', 'c1', 'a2', 'c2', 'a3', undefined]);
  assert.equal(waiting.size, 0);
  waiting.add('a', 'a5');
  assert.deepEqual([waiting.clear(), waiting.size, waiting.next()], [['a5'], 0, undefined]);
});

test('the room is a quarter for each tenant unless told otherwise, and takes no nonsense', () => {
  assert.deepEqual(roomOf({}), room(5000, 1250));
  assert.deepEqual(roomOf({ maxWaitingCalls: 3 }), room(3, 1));
  assert.deepEqual(roomOf({ maxWaitingCalls: 10, tenantShare: 1 }), room(10));
  for (const options of [{ maxWaitingCalls: 0 }, { maxWaitingCalls: 1.5 }, { maxWaitingCalls: Number.NaN }, { tenantShare: 0 }, { tenantShare: 1.1 }, { tenantShare: Number.NaN }]) assert.throws(() => roomOf(options), { code: ErrorCodes.VALIDATION_FAILED });
});

/*
 * The event loop runs timers, then I/O, then immediates. Work that starts in the callback of some
 * I/O is the hard case: the first immediate after it still comes before the timers.
 */
test('one long piece of work is followed by a turn for timers, before the next piece, also when an I/O callback began it', async () => {
  const queue = new SerialQueue(room(100));
  const log: string[] = [];
  const work = (name: string) => async (): Promise<void> => {
    // A statement on a slow disk: nothing else runs meanwhile.
    for (const until = performance.now() + 20; performance.now() < until; );
    log.push(name);
  };
  await new Promise<unknown>((resolve) => {
    stat('.', () => {
      // Set before the work, which begins at once: so it is due when the first piece ends.
      const timer = setInterval(() => log.push('tick'), 1);
      const calls = Promise.all([queue.run('t', work('1')), queue.run('t', work('2')), queue.run('t', work('3'))]);
      resolve(calls.finally(() => clearInterval(timer)));
    });
  });
  assert.deepEqual(log.join(' ').replaceAll(/(tick ?)+/g, 'tick ').trim(), '1 tick 2 tick 3');
});
