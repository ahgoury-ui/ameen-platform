import assert from 'node:assert/strict';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { eventually, refused, type CaseDefinition } from './harness.js';

const event = { type: 'e', data: {} };
/** Longer than any retry or poll that a store would still have running. */
const LONG = 1_500;

/** What keeps this process alive, apart from its own output. */
const handles = (): number => process.getActiveResourcesInfo().filter((name) => /Timeout|Immediate|TCP|DNS|FSReq/.test(name)).length;

const TICK_MS = 10;

/** How often a timer fires while `work` runs, and how long that takes. */
async function ticksDuring(work: () => Promise<unknown>): Promise<{ ticks: number; ms: number }> {
  let ticks = 0;
  const timer = setInterval(() => (ticks += 1), TICK_MS);
  const started = performance.now();
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  return { ticks, ms: performance.now() - started };
}

export const lifecycleCases: readonly CaseDefinition[] = [
  {
    name: 'a timer keeps firing during a burst of store calls, at once or one after another',
    async body({ storage: { events, kv }, a }) {
      const append = (n: number): Promise<number> => events.append(a, `s${n % 10}`, [event]);
      let burst = { ticks: 0, ms: 0 };
      for (let calls = 250; calls <= 4_000 && burst.ms < 300; calls *= 2) burst = await ticksDuring(() => Promise.all(Array.from({ length: calls }, (_, n) => append(n))));
      const inOrder = await ticksDuring(async () => {
        for (const until = performance.now() + 300; performance.now() < until; ) await kv.set(a, 'n', 'k', 1);
      });
      for (const { ticks, ms } of [burst, inOrder]) assert.ok(ticks >= Math.floor(ms / (10 * TICK_MS)), `${ticks} ticks of ${TICK_MS} ms in ${ms} ms`);
    },
  },
  {
    name: 'more calls than may wait are refused at once as unavailable, and later ones are served again',
    async body({ openWith, a }) {
      const { storage: { kv } } = await openWith({ maxWaitingCalls: 3 });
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
