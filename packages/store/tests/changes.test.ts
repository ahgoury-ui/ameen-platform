import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeFeed, OVERLAP_MS, StreamPump, type Change } from '../src/changes.js';

const change = (sequence: number, stream = 's'): Change => ({ tenantId: 't', stream, sequence });

test('a change reported twice, by notification and by poll, is passed on once; a missed one is found by the poll', async () => {
  let now = 1_000_000;
  let rows: Change[] = [change(3)];
  const asked: (number | undefined)[] = [];
  const feed = new ChangeFeed({ interval: () => 1_000_000, poll: async (since) => (asked.push(since), { now, changes: rows }) }, () => {});
  const heard: Change[] = [];
  const leave = await feed.join((item) => heard.push(item));
  assert.deepEqual(heard, [], 'what was there before joining is not news');
  feed.publish(change(4));
  rows = [change(4)];
  now += 1000;
  feed.wake();
  rows = [change(4), change(9), change(1, 'other')];
  feed.wake();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(heard, [change(4), change(9), change(1, 'other')]);
  assert.deepEqual(asked, [undefined, 1_000_000 - OVERLAP_MS, 1_001_000 - OVERLAP_MS], 'polls look back for rows committed late');
  leave();
  feed.publish(change(10));
  assert.equal(heard.length, 3);
  await feed.close();
});

test('polling goes on after a failed poll', async () => {
  const errors: unknown[] = [];
  let fail = false;
  let rows: Change[] = [];
  const poll = async (): Promise<{ now: number; changes: Change[] }> => {
    if (fail) throw new Error('down');
    return { now: 1, changes: rows };
  };
  const feed = new ChangeFeed({ interval: () => 5, poll }, (error) => errors.push(error));
  const heard: Change[] = [];
  await feed.join((item) => heard.push(item));
  fail = true;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(errors.length > 1);
  rows = [change(1)];
  fail = false;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(heard, [change(1)]);
  await feed.close();
});

test('a pump delivers everything in batches and in order, and nothing after stop', async () => {
  const total = StreamPump.BATCH * 2 + 1;
  const heard: number[] = [];
  const read = async (after: number, limit: number): Promise<{ sequence: number }[]> =>
    Array.from({ length: Math.min(limit, total - after) }, (_, index) => ({ sequence: after + index + 1 }));
  const pump = new StreamPump(0, read, (event) => void heard.push(event.sequence), () => {});
  pump.signal();
  pump.signal();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(heard, Array.from({ length: total }, (_, index) => index + 1));
  await pump.stop();
  pump.signal();
  assert.equal(heard.length, total);
});
