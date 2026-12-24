import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { ChangeFeed, OVERLAP_MS, StreamPump, type Change, type ChangeSource } from '../src/changes.js';
import { eventually } from '../src/conformance/harness.js';

const change = (sequence: number, stream = 's'): Change => ({ tenantId: 't', stream, sequence });

/** A store whose streams the test sets, and that counts what it is asked. */
class FakeSource implements ChangeSource {
  now = 1_000_000;
  rows: Change[] = [];
  down = false;
  everyMs: number | undefined;
  readonly headsAsked: (readonly (readonly [string, string])[])[] = [];
  readonly changesAsked: (readonly [number | undefined, readonly string[]])[] = [];
  start(): void {}
  notifies = (): boolean => true;
  interval = (degraded: boolean): number | undefined => (degraded ? 5 : this.everyMs);
  async heads(streams: readonly (readonly [string, string])[]): Promise<Change[]> {
    this.headsAsked.push(streams);
    if (this.down) throw new Error('down');
    return this.rows.filter((row) => streams.some(([tenantId, stream]) => tenantId === row.tenantId && stream === row.stream));
  }
  async changes(since: number | undefined, prefixes: readonly string[]): Promise<{ now: number; changes: Change[] }> {
    this.changesAsked.push([since, prefixes]);
    if (this.down) throw new Error('down');
    return { now: this.now, changes: this.rows };
  }
}

function feedOf(source: ChangeSource): { feed: ChangeFeed; errors: unknown[] } {
  const errors: unknown[] = [];
  return { feed: new ChangeFeed(source, (error) => errors.push(error)), errors };
}

const reader = (total: () => number) => async (after: number, limit: number): Promise<{ sequence: number }[]> =>
  Array.from({ length: Math.min(limit, Math.max(0, total() - after)) }, (_, index) => ({ sequence: after + index + 1 }));

test('a watcher hears each growth once, by what the store says; what was there before is not news', async () => {
  const source = new FakeSource();
  source.rows = [change(3)];
  const { feed } = feedOf(source);
  const heard: Change[] = [];
  const leave = await feed.watch('', (item) => heard.push(item));
  assert.deepEqual(heard, []);
  source.rows = [change(4)];
  source.now += 1000;
  feed.wake();
  await eventually(() => heard.length === 1, 'the change is heard');
  feed.wake();
  await eventually(() => source.changesAsked.length === 3, 'a wake-up without news is looked into');
  source.rows = [change(4), change(9), change(1, 'other')];
  feed.wake();
  await eventually(() => heard.length === 3, 'both changes are heard');
  assert.deepEqual(heard, [change(4), change(9), change(1, 'other')]);
  assert.deepEqual(source.changesAsked.slice(0, 3).map(([since]) => since), [undefined, 1_000_000 - OVERLAP_MS, 1_001_000 - OVERLAP_MS], 'looks reach back for rows committed late');
  leave();
  source.rows = [change(10)];
  feed.wake();
  await sleep(50);
  assert.equal(heard.length, 3);
  await feed.close();
});

test('a flood of wake-ups costs a few looks, and a thousand subscriptions share each', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  for (let n = 0; n < 1000; n += 1) feed.subscribe(['t', `s${n}`], 0, reader(() => 0), () => {});
  const started = performance.now();
  for (let round = 0; round < 100; round += 1) {
    for (let n = 0; n < 1000; n += 1) feed.wake();
    await sleep(1);
  }
  const most = (performance.now() - started) / 20 + 2;
  assert.ok(source.headsAsked.length >= 1 && source.headsAsked.length <= most, `${source.headsAsked.length} looks`);
  assert.equal(source.headsAsked.at(-1)?.length, 1000);
  assert.deepEqual(source.changesAsked, [], 'subscriptions never ask for the streams of others');
  await feed.close();
});

test('many watchers that arrive together share one look', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  await Promise.all(Array.from({ length: 50 }, () => feed.watch('a', () => {})));
  assert.ok(source.changesAsked.length <= 2, `${source.changesAsked.length} looks`);
  assert.deepEqual(source.changesAsked[0]?.[1], ['a']);
  await feed.close();
});

test('whoever waits for a look gets it at once, also when a timer for one is due and has not fired yet', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const source = new FakeSource();
  const { feed } = feedOf(source);
  await feed.watch('', () => {});
  await sleep(0);
  now = 5;
  feed.wake();
  now = 1_000;
  const asked = source.changesAsked.length;
  const second = feed.watch('', () => {});
  assert.equal(source.changesAsked.length, asked + 1, 'a timer keeps no process alive, so the caller could wait for ever');
  await second;
  await feed.close();
});

test('new subscriptions do not put off the next look', async () => {
  const source = new FakeSource();
  source.everyMs = 30;
  const { feed } = feedOf(source);
  for (let n = 0; n < 20; n += 1) {
    feed.subscribe(['t', `s${n}`], 0, reader(() => 0), () => {});
    await sleep(10);
  }
  assert.ok(source.headsAsked.length >= 2);
  await feed.close();
});

test('looking goes on after a failure, and what happened meanwhile is found', async () => {
  const source = new FakeSource();
  source.everyMs = 5;
  const { feed, errors } = feedOf(source);
  const [watched, heard]: [Change[], number[]] = [[], []];
  let last = 0;
  await feed.watch('', (item) => watched.push(item));
  feed.subscribe(['t', 's'], 0, reader(() => last), (item: { sequence: number }) => void heard.push(item.sequence));
  source.down = true;
  await eventually(() => errors.length > 1, 'failures are reported');
  source.rows = [change(2)];
  last = 2;
  source.down = false;
  await eventually(() => watched.length === 1 && heard.length === 2, 'the change is found');
  await feed.close();
  assert.deepEqual([watched, heard], [[change(2)], [1, 2]]);
});

test('a watcher cannot be added while the store is down', async () => {
  const source = new FakeSource();
  source.down = true;
  const { feed } = feedOf(source);
  await assert.rejects(feed.watch('', () => {}), /down/);
  await feed.close();
});

test('after close nothing is delivered, reported or asked for, whoever forgot to stop', async () => {
  const source = new FakeSource();
  source.everyMs = 1;
  const { feed, errors } = feedOf(source);
  let deliveries = 0;
  let last = 0;
  await feed.watch('', () => (deliveries += 1));
  feed.subscribe(['t', 's'], 0, async (after, limit) => (source.down ? Promise.reject(new Error('down')) : reader(() => last)(after, limit)), () => void (deliveries += 1));
  await sleep(10);
  await feed.close();
  const before = [errors.length, source.headsAsked.length, deliveries];
  source.rows = [change(5)];
  last = 5;
  source.down = true;
  feed.wake();
  feed.appended();
  await sleep(50);
  assert.deepEqual([errors.length, source.headsAsked.length, deliveries], before);
  assert.throws(() => feed.subscribe(['t', 's'], 0, reader(() => 0), () => {}), { code: 'unavailable' });
  await assert.rejects(feed.watch('', () => {}), { code: 'unavailable' });
});

test('a pump delivers everything in batches and in order, and nothing after stop', async () => {
  const total = StreamPump.BATCH * 2 + 1;
  const heard: number[] = [];
  const pump = new StreamPump(0, reader(() => total), (event: { sequence: number }) => void heard.push(event.sequence), () => {}, () => {});
  pump.signal();
  pump.signal();
  await eventually(() => heard.length >= total, 'all are delivered');
  assert.deepEqual(heard, Array.from({ length: total }, (_, index) => index + 1));
  await pump.stop();
  pump.signal();
  pump.offer(total + 5);
  assert.equal(heard.length, total);
});

test('a pump is not held up by a head whose events were trimmed', async () => {
  let reads = 0;
  const pump = new StreamPump(0, async () => ((reads += 1), []), () => {}, () => {}, () => {});
  pump.offer(5);
  await sleep(5);
  pump.offer(5);
  await sleep(5);
  assert.equal(reads, 1);
  await pump.stop();
});
