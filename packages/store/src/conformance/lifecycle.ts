import assert from 'node:assert/strict';
import { ErrorCodes } from '@ameen/kernel';
import { eventually, refused, type CaseDefinition } from './harness.js';

const event = { type: 'e', data: {} };
/** Longer than any retry or poll that a store would still have running. */
const LONG = 1_500;

/** What keeps this process alive, apart from its own output. */
const handles = (): number => process.getActiveResourcesInfo().filter((name) => /Timeout|Immediate|TCP|DNS|FSReq/.test(name)).length;

export const lifecycleCases: readonly CaseDefinition[] = [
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
