import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { ChangeFeed, StreamPump, withoutCovered, type Change, type ChangeSource, type Look, type StreamKey } from '../src/changes.js';
import { eventually } from '../src/conformance/harness.js';

const change = (sequence: number, stream = 's'): Change => ({ tenantId: 't', stream, sequence });

/** A store whose streams the test sets, and that counts what it is asked. */
class FakeSource implements ChangeSource {
  #position = 0;
  readonly #rows = new Map<string, Change & { position: number }>();
  down = false;
  everyMs: number | undefined;
  /** How long to wait after a failure. */
  retryMs = 5;
  /** How many changes one look reports. */
  page = 1_000;
  /** Set to make the next look say that its cursor is worth nothing. */
  replaced = false;
  /** While set, looks wait for it after they have read. */
  hold: Promise<void> | undefined;
  readonly asked: { readonly cursor: string | undefined; readonly streams: readonly StreamKey[]; readonly prefixes: readonly string[] }[] = [];
  grow(...changes: Change[]): void {
    this.#position += 1;
    for (const item of changes) this.#rows.set(item.stream, { ...item, position: this.#position });
  }
  start(): void {}
  notifies = (): boolean => true;
  interval = (degraded: boolean): number | undefined => (degraded ? this.retryMs : this.everyMs);
  async look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    this.asked.push({ cursor, streams, prefixes });
    if (this.down) throw new Error('down');
    const resync = this.replaced && cursor !== undefined;
    const usable = cursor !== undefined && !resync;
    this.replaced = false;
    const fresh = [...this.#rows.values()].filter((row) => row.position > (usable ? Number(cursor) : -1)).sort((x, y) => x.position - y.position);
    const page = usable ? fresh.slice(0, this.page) : [];
    const more = usable && fresh.length > page.length;
    const plain = ({ tenantId, stream, sequence }: Change): Change => ({ tenantId, stream, sequence });
    const result = {
      cursor: String(more ? page.at(-1)?.position : this.#position),
      heads: fresh.filter((row) => streams.some(([, stream]) => stream === row.stream)).map(plain),
      grown: page.filter((row) => prefixes.some((prefix) => row.stream.startsWith(prefix))).map(plain),
      more,
      resync,
    };
    await this.hold;
    return result;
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
  source.grow(change(3));
  const { feed } = feedOf(source);
  const heard: Change[] = [];
  const leave = await feed.watch('', (item) => heard.push(item));
  assert.deepEqual(heard, []);
  source.grow(change(4));
  feed.wake();
  await eventually(() => heard.length === 1, 'the change is heard');
  feed.wake();
  await eventually(() => source.asked.length === 3, 'a wake-up without news is looked into');
  source.grow(change(9), change(1, 'other'));
  feed.wake();
  await eventually(() => heard.length === 3, 'both changes are heard');
  assert.deepEqual(heard, [change(4), change(9), change(1, 'other')]);
  assert.deepEqual(source.asked.map(({ cursor }) => cursor), [undefined, '1', '2', '2'], 'each look goes on where the last one ended');
  leave();
  source.grow(change(10));
  feed.wake();
  await sleep(50);
  assert.equal(heard.length, 3);
  await feed.close();
});

test('a watcher that arrives during a look is not told of what that look found, and nobody is told twice', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  const [first, second]: [Change[], Change[]] = [[], []];
  await feed.watch('s', (item) => first.push(item));
  let release = (): void => {};
  source.hold = new Promise((resolve) => (release = resolve));
  source.grow(change(1));
  feed.wake();
  await eventually(() => source.asked.length === 2, 'the look runs');
  const joining = feed.watch('s', (item) => second.push(item));
  source.grow(change(2));
  source.hold = undefined;
  release();
  await joining;
  source.grow(change(3));
  feed.wake();
  await eventually(() => second.length === 1, 'the new watcher hears the next change');
  assert.deepEqual([first, second], [[change(1), change(2), change(3)], [change(3)]]);
  assert.deepEqual(withoutCovered(['s', 'st', 's', 'a']), ['s', 'a']);
  await feed.close();
});

test('a subscriber that arrives during a look misses nothing that the look has passed', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  await feed.watch('', () => {});
  let release = (): void => {};
  source.hold = new Promise((resolve) => (release = resolve));
  feed.wake();
  await eventually(() => source.asked.length === 2, 'the look runs');
  // Its first read happens before the append, and the append before the end of the look.
  let [last, reads] = [0, 0];
  const heard: number[] = [];
  feed.subscribe(['t', 'new'], 0, (after, limit) => ((reads += 1), reader(() => last)(after, limit)), (item: { sequence: number }) => void heard.push(item.sequence));
  await eventually(() => reads === 1, 'the first read is done');
  last = 1;
  source.hold = undefined;
  release();
  await eventually(() => heard.length === 1, 'the event arrives');
  await feed.close();
});

test('a subscriber whose read failed reads again, although the store reports the change only once', async () => {
  const source = new FakeSource();
  const { feed, errors } = feedOf(source);
  let failures = 0;
  let last = 0;
  const heard: number[] = [];
  feed.subscribe(['t', 's'], 0, async (after, limit) => {
    if (last > 0 && failures < 3) throw new Error(`failure ${(failures += 1)}`);
    return reader(() => last)(after, limit);
  }, (item: { sequence: number }) => void heard.push(item.sequence));
  await sleep(10);
  last = 1;
  source.grow(change(1));
  feed.wake();
  await eventually(() => heard.length === 1, 'the event arrives after all');
  assert.equal(errors.length, 3);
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
  assert.ok(source.asked.length >= 1 && source.asked.length <= most, `${source.asked.length} looks`);
  assert.equal(source.asked.at(-1)?.streams.length, 1000);
  assert.ok(source.asked.every(({ prefixes }) => prefixes.length === 0), 'subscriptions never ask for the streams of others');
  await feed.close();
});

test('many watchers that arrive together share one look', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  await Promise.all(Array.from({ length: 50 }, () => feed.watch('a', () => {})));
  assert.ok(source.asked.length <= 2, `${source.asked.length} looks`);
  feed.wake();
  await eventually(() => source.asked.length === 3, 'the next look');
  assert.deepEqual(source.asked[2]?.prefixes, ['a']);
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
  const asked = source.asked.length;
  const second = feed.watch('', () => {});
  assert.equal(source.asked.length, asked + 1, 'a timer keeps no process alive, so the caller could wait for ever');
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
  assert.ok(source.asked.length >= 2);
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
  source.grow(change(2));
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
  const before = [errors.length, source.asked.length, deliveries];
  source.grow(change(5));
  last = 5;
  source.down = true;
  feed.wake();
  feed.appended();
  await sleep(50);
  assert.deepEqual([errors.length, source.asked.length, deliveries], before);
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

test('a long report comes page by page without pauses, and a watcher that arrives meanwhile hears only what is new to it', async () => {
  const source = new FakeSource();
  source.page = 3;
  const { feed, errors } = feedOf(source);
  const [first, second]: [string[], string[]] = [[], []];
  await feed.watch('', ({ stream }) => first.push(stream));
  let release = (): void => {};
  source.hold = new Promise((resolve) => (release = resolve));
  for (let n = 0; n < 20; n += 1) source.grow(change(1, `s${n}`));
  feed.wake();
  await eventually(() => source.asked.length === 2, 'the first page is read');
  const joining = feed.watch('', ({ stream }) => second.push(stream));
  source.hold = undefined;
  release();
  await joining;
  assert.deepEqual(first, Array.from({ length: 20 }, (_, n) => `s${n}`));
  assert.deepEqual(second, []);
  assert.equal(source.asked.length, 1 + 7 + 1, 'seven pages, and one look that starts after the new watcher came');
  // A failure in the middle loses nothing, and whoever waits is told.
  for (let n = 0; n < 7; n += 1) source.grow(change(2, `s${n}`));
  source.hold = new Promise((resolve) => (release = resolve));
  feed.wake();
  await eventually(() => source.asked.length === 10, 'the first page is read again');
  source.down = true;
  source.hold = undefined;
  const refusedWatch = assert.rejects(feed.watch('', () => {}), /down/);
  release();
  await refusedWatch;
  source.down = false;
  await eventually(() => first.length === 27, 'the rest is reported after the failure');
  assert.deepEqual(first.slice(20), Array.from({ length: 7 }, (_, n) => `s${n}`));
  assert.ok(errors.length >= 1);
  await feed.close();
});

test('a report that fails half-way is tried again at the slow pace, and a wake-up from before the failure is not forgotten', async () => {
  const source = new FakeSource();
  [source.page, source.retryMs] = [1, 200];
  const { feed, errors } = feedOf(source);
  const heard: Change[] = [];
  await feed.watch('', (item) => heard.push(item));
  let release = (): void => {};
  source.hold = new Promise((resolve) => (release = resolve));
  source.grow(change(1, 'x'));
  source.grow(change(1, 'y'));
  feed.wake();
  await eventually(() => source.asked.length === 2, 'the first page is read');
  feed.wake();
  [source.down, source.hold] = [true, undefined];
  release();
  const started = performance.now();
  await sleep(900);
  const most = (performance.now() - started) / 200 + 2;
  assert.ok(errors.length >= 1 && errors.length <= most, `${errors.length} failures`);
  const before = source.asked.length;
  source.down = false;
  await eventually(() => source.asked.length === before + 2, 'the second page, and one look for the wake-up');
  assert.deepEqual(heard, [change(1, 'x'), change(1, 'y')]);
  await feed.close();
});

test('when the store cannot tell what happened, watchers hear exactly that, and subscribers read on from where they are', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  const [notices, heard]: [Change[], number[]] = [[], []];
  let [resyncs, last] = [0, 2];
  await feed.watch('', (item) => notices.push(item), () => (resyncs += 1));
  feed.subscribe(['t', 's'], 0, reader(() => last), (item: { sequence: number }) => void heard.push(item.sequence));
  await eventually(() => heard.length === 2, 'the subscriber has what there is');
  last = 450;
  source.grow(change(450), change(9, 'other'));
  source.replaced = true;
  feed.wake();
  await eventually(() => heard.length === 450, 'the subscriber catches up');
  assert.deepEqual(heard, Array.from({ length: 450 }, (_, index) => index + 1));
  assert.deepEqual([resyncs, notices], [1, []], 'history is not replayed as news');
  source.grow(change(10, 'other'));
  feed.wake();
  await eventually(() => notices.length === 1, 'and then news arrives as before');
  assert.deepEqual([resyncs, notices], [1, [change(10, 'other')]]);
  await feed.close();
});

test('nothing that happened while nobody listened is read when somebody comes back', async () => {
  const source = new FakeSource();
  source.page = 2;
  const { feed } = feedOf(source);
  (await feed.watch('', () => {}))();
  for (let n = 0; n < 50; n += 1) source.grow(change(1, `s${n}`));
  await feed.watch('', () => assert.fail('that is old'));
  assert.deepEqual(source.asked.map(({ cursor }) => cursor), [undefined, undefined]);
  await feed.close();
});

test('a slow look puts off no other: the next one starts when it is over, or after the gap at most', async () => {
  const source = new FakeSource();
  const { feed } = feedOf(source);
  const heard: Change[] = [];
  await feed.watch('', (item) => heard.push(item));
  let release = (): void => {};
  for (const [round, wakeDuring] of [[1, true], [2, false]] as const) {
    source.hold = new Promise((resolve) => (release = resolve));
    const looks = source.asked.length;
    feed.wake();
    await eventually(() => source.asked.length === looks + 1, 'the look runs');
    await sleep(500);
    source.grow(change(round));
    if (wakeDuring) feed.wake();
    source.hold = undefined;
    release();
    if (!wakeDuring) await sleep(0);
    const released = performance.now();
    feed.wake();
    await eventually(() => heard.length === round, 'the change is heard');
    assert.ok(performance.now() - released < 250, `heard after ${performance.now() - released} ms`);
  }
  await feed.close();
  for (const gap of [-1, 501, Number.NaN]) assert.throws(() => new ChangeFeed(source, () => {}, gap), { code: 'validation_failed' });
});
