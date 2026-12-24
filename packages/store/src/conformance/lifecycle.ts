import assert from 'node:assert/strict';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { eventually, refused, type CaseDefinition } from './harness.js';

const event = { type: 'e', data: {} };
/** Longer than any retry or poll that a store would still have running. */
const LONG = 1_500;

/** What keeps this process alive, apart from its own output. */
const handles = (): number => process.getActiveResourcesInfo().filter((name) => /Timeout|Immediate|TCP|DNS|FSReq/.test(name)).length;

/** How far a timer may lag behind the longest single call, which nothing can interrupt. */
const LAG_MS = 100;
/** Work that takes this long without its longest call shows whether timers get a turn in between. */
const ENOUGH_MS = 4 * LAG_MS;

interface Watched {
  /** How long the calls took, without the longest pause between two of them ending. */
  readonly ms: number;
  /** The longest time without a tick, beyond the longest time in it that passed without a call ending. */
  readonly lag: number;
}

/**
 * Runs calls next to a timer. A slow disk makes single calls long, and with them the time between
 * two ticks. A store that holds up the process makes that time long while calls end one by one.
 */
async function besideTimer(work: (ended: () => void) => Promise<unknown>): Promise<Watched> {
  const started = performance.now();
  const longest = { pause: 0, inTick: 0, lag: 0 };
  let [lastCall, lastTick] = [started, started];
  const ended = (): void => {
    const now = performance.now();
    longest.inTick = Math.max(longest.inTick, now - lastCall);
    longest.pause = Math.max(longest.pause, now - lastCall);
    lastCall = now;
  };
  const tick = (): void => {
    const now = performance.now();
    longest.lag = Math.max(longest.lag, now - lastTick - Math.max(longest.inTick, now - lastCall));
    longest.inTick = 0;
    lastTick = now;
  };
  const timer = setInterval(tick, 1);
  try {
    await work(ended);
  } finally {
    clearInterval(timer);
    tick();
  }
  return { ms: lastTick - started - longest.pause, lag: longest.lag };
}

export const lifecycleCases: readonly CaseDefinition[] = [
  {
    name: 'timers get their turn during a burst of store calls, at once or one after another, up to the longest single call',
    async body({ openWith, a }) {
      const { storage: { events, kv } } = await openWith({ maxWaitingCalls: 200_000, tenantShare: 1 });
      const call = (n: number): Promise<unknown> => (n % 4 === 0 ? events.append(a, `s${n % 10}`, [event]) : kv.set(a, 'n', `k${n % 10}`, n));
      const burst = (calls: number): Promise<Watched> => besideTimer((ended) => Promise.all(Array.from({ length: calls }, (_, n) => call(n).then(ended))));
      let [calls, atOnce] = [500, await burst(500)];
      while (atOnce.ms < ENOUGH_MS && calls < 64_000) atOnce = await burst((calls *= 2));
      const inOrder = await besideTimer(async (ended) => {
        const until = performance.now() + 2 * ENOUGH_MS;
        for (let n = 0; performance.now() < until; n += 1) await call(n).then(ended);
      });
      for (const [how, { lag }] of Object.entries({ atOnce, inOrder })) assert.ok(lag < LAG_MS, `${how}: no timer fired for ${lag} ms more than the longest call took`);
      assert.ok(atOnce.ms >= ENOUGH_MS, `${calls} calls took only ${atOnce.ms} ms, which proves nothing`);
    },
  },
  {
    name: 'more calls than may wait are refused at once as unavailable, and later ones are served again',
    async body({ openWith, a }) {
      const { storage: { kv } } = await openWith({ maxWaitingCalls: 3, tenantShare: 1 });
      const results = await Promise.allSettled(Array.from({ length: 60 }, (_, n) => kv.set(a, 'full', `k${n}`, n)));
      const done = results.filter((result) => result.status === 'fulfilled').length;
      assert.ok(done >= 4 && done < 30, `${done} of 60 calls were served`);
      for (const result of results) {
        if (result.status === 'fulfilled') continue;
        assert.ok(result.reason instanceof PlatformError);
        assert.deepEqual([result.reason.code, result.reason.retryable], [ErrorCodes.UNAVAILABLE, true]);
      }
      assert.equal((await kv.list(a, 'full', { limit: 100 })).items.length, done, 'what was refused did not happen');
      for (let n = 0; n < 10; n += 1) await kv.set(a, 'full', 'again', n);
      assert.equal((await kv.get(a, 'full', 'again'))?.value, 9);
    },
  },
  {
    name: 'a tenant that floods the store is refused beyond its share, and neither refuses nor holds up another tenant',
    async body({ openWith, a, b, root }) {
      const { storage: { kv }, platform } = await openWith({ maxWaitingCalls: 400 });
      let served = 0;
      const flood = Array.from({ length: 1_000 }, (_, n) => kv.set(a, 'n', `k${n}`, n).then(() => (served += 1)));
      const accepted = Promise.allSettled(flood);
      // Many more than the whole room holds were sent. These still get in, and get their turn.
      await kv.set(b, 'n', 'k', 'b');
      assert.equal((await kv.get(b, 'n', 'k'))?.value, 'b');
      await platform.ready(root);
      const before = served;
      const results = await accepted;
      const total = results.filter((result) => result.status === 'fulfilled').length;
      // A quarter of the room, and those that did not have to wait.
      assert.ok(total >= 100 && total <= 120, `${total} calls of the flood were served`);
      assert.ok(before <= total / 2, `the other tenant had to wait for ${before} of ${total} calls`);
      for (const result of results) if (result.status === 'rejected') assert.equal(result.reason.code, ErrorCodes.UNAVAILABLE);
    },
  },
  {
    name: 'a look for changes that had to wait puts off no later delivery',
    async body({ openWith, a, b, root }) {
      const { storage: { events, kv }, platform } = await openWith({ maxWaitingCalls: 200_000, tenantShare: 1 });
      const busy = (calls: number): Promise<unknown>[] => Array.from({ length: calls }, (_, n) => kv.set(n % 2 ? a : b, 'n', `k${n % 10}`, n));
      const started = performance.now();
      await Promise.all(busy(4_000));
      const calls = Math.min(150_000, Math.ceil((4_000 * 1_500) / (performance.now() - started)));
      const heard: string[] = [];
      await platform.watch(root, 'w', ({ stream }) => heard.push(stream));
      // The append is followed by a look, which waits among calls that take more than a second.
      await Promise.all([events.append(a, 'w-first', [event]), ...busy(calls)]);
      await events.append(a, 'w-last', [event]);
      const appended = performance.now();
      await eventually(() => heard.includes('w-last'), 'the last append is heard');
      assert.ok(performance.now() - appended < 1_000, `heard after ${performance.now() - appended} ms`);
    },
  },
  {
    name: 'closing lets every accepted call finish, and refuses new ones at once',
    async body({ storage, platform, a, b, root, persistent, reopen }) {
      const writes = Array.from({ length: 40 }, (_, n) => (n % 2 ? storage.events.append(n % 4 === 1 ? a : b, 's', [event]) : storage.kv.set(a, 'n', `k${n}`, n)));
      const closing = platform.close(root);
      const started = performance.now();
      await refused(storage.kv.set(a, 'n', 'late', 1), ErrorCodes.UNAVAILABLE);
      await refused(storage.events.subscribe(a, 's', () => {}), ErrorCodes.UNAVAILABLE);
      await refused(platform.leaseJobs(root, ['q'], { workerId: 'w', leaseMs: 1000 }), ErrorCodes.UNAVAILABLE);
      assert.ok(performance.now() - started < 1_000, 'without waiting for the calls before them');
      assert.deepEqual((await Promise.allSettled(writes)).filter((result) => result.status === 'rejected'), []);
      await closing;
      if (!persistent) return;
      const again = (await reopen()).storage;
      assert.equal((await again.kv.list(a, 'n', { limit: 100 })).items.length, 20);
      assert.equal(await again.kv.get(a, 'n', 'late'), undefined);
      assert.deepEqual([(await again.events.bounds(a, 's')).last, (await again.events.bounds(b, 's')).last], [10, 10]);
    },
  },
  {
    name: 'closing ends subscriptions and watches that nobody stopped: silently, and with nothing left running',
    async body({ another, a, root, errors }) {
      const before = handles();
      const [node, writer] = [await another(), await another()];
      let heard = 0;
      let closing: Promise<void> | undefined;
      const stops = [
        // Closes in the middle of a delivery that takes several reads.
        await node.storage.events.subscribe(a, 's', () => {
          heard += 1;
          closing ??= node.platform.close(root);
        }),
        await node.platform.watch(root, '', () => (heard += 1)),
      ];
      await writer.storage.events.append(a, 's', Array.from({ length: 900 }, () => event));
      await eventually(() => closing !== undefined, 'the first event arrives');
      await closing;
      const until = heard;
      if (writer !== node) await writer.storage.events.append(a, 's', [event]);
      await writer.platform.close(root);
      await new Promise((resolve) => setTimeout(resolve, LONG));
      assert.deepEqual([heard, errors], [until, []]);
      await eventually(() => handles() <= before, 'timers and connections are gone');
      for (const stop of stops) await stop();
    },
  },
];
