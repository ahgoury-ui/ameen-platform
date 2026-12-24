import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { SerialQueue } from '../src/front/queue.js';

/** Work that ends when the test says so. */
function gate(): { work: () => Promise<string>; open(): void } {
  let open = (): void => {};
  const opened = new Promise<string>((resolve) => (open = () => resolve('done')));
  return { work: () => opened, open: () => open() };
}

test('work runs one piece at a time in the order given, and a failure stops only its own caller', async () => {
  const queue = new SerialQueue(100);
  const log: string[] = [];
  const work = (name: string, fails = false) => async (): Promise<string> => {
    log.push(`${name} starts`);
    await new Promise((resolve) => setTimeout(resolve, 2));
    log.push(`${name} ends`);
    if (fails) throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([queue.run(work('a')), queue.run(work('b', true)), queue.run(work('c'))]);
  assert.deepEqual(results.map((result) => (result.status === 'fulfilled' ? result.value : String(result.reason))), ['a', 'Error: b', 'c']);
  assert.deepEqual(log, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  await assert.rejects(queue.run(() => { throw new Error('at once'); }), /at once/);
  assert.equal(await queue.run(work('d')), 'd');
});

test('as many may wait as it was told, besides the one that runs', async () => {
  const queue = new SerialQueue(2);
  const first = gate();
  const accepted = [queue.run(first.work), queue.run(async () => 'second'), queue.run(async () => 'third')];
  await refused(queue.run(async () => 'fourth'), ErrorCodes.UNAVAILABLE);
  first.open();
  assert.deepEqual(await Promise.all(accepted), ['done', 'second', 'third']);
  assert.equal(await queue.run(async () => 'fifth'), 'fifth');
  assert.equal(await new SerialQueue(0).run(async () => 'alone'), 'alone');
});

test('closing by force refuses what has not started at once, and waits for the piece in progress', async () => {
  const queue = new SerialQueue(10);
  const first = gate();
  const running = queue.run(first.work);
  let started = false;
  const waiting = queue.run(async () => (started = true));
  let closed = false;
  const closing = queue.close(true).then(() => (closed = true));
  await refused(waiting, ErrorCodes.UNAVAILABLE);
  assert.equal(closed, false);
  first.open();
  assert.equal(await running, 'done');
  await closing;
  assert.equal(started, false);
  await refused(queue.run(async () => 1), ErrorCodes.UNAVAILABLE);
});

test('closing without force does what is waiting first', async () => {
  const queue = new SerialQueue(10);
  const work = [1, 2, 3].map((n) => queue.run(async () => n));
  await queue.close(false);
  assert.deepEqual(await Promise.all(work), [1, 2, 3]);
  await refused(queue.run(async () => 1), ErrorCodes.UNAVAILABLE);
});
