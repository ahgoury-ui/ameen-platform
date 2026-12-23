import assert from 'node:assert/strict';
import { ErrorCodes, tryCurrentTenantContext, withTenant, type ChangeNotice, type NewEvent, type StoredEvent } from '@ameen/kernel';
import { eventually, refused, sampleTenant, settle, type CaseDefinition } from './harness.js';

const event = (n: number): NewEvent => ({ type: 'e', data: { n } });
const numbers = (events: readonly StoredEvent[]): unknown[] => events.map((item) => item.data['n']);
const { CONFLICT, VALIDATION_FAILED } = ErrorCodes;

export const eventCases: readonly CaseDefinition[] = [
  {
    name: 'appends in order from 1 without gaps, and reads from any point',
    async body({ storage: { events }, clock, a }) {
      assert.deepEqual(await events.bounds(a, 's'), { last: 0, firstRetained: 1 });
      assert.deepEqual(await events.read(a, 's'), []);
      assert.equal(await events.append(a, 's', [event(1), event(2)]), 2);
      assert.equal(await events.append(a, 's', [event(3)]), 3);
      assert.equal(await events.append(a, 't', [event(9)]), 1);
      const all = await events.read(a, 's');
      assert.deepEqual(all[0], { stream: 's', sequence: 1, type: 'e', data: { n: 1 }, recordedAt: new Date(clock.now()).toISOString() });
      assert.deepEqual(all.map((item) => item.sequence), [1, 2, 3]);
      assert.deepEqual(numbers(await events.read(a, 's', { afterSequence: 1, limit: 1 })), [2]);
      assert.deepEqual(await events.read(a, 's', { afterSequence: 3 }), []);
      await refused(events.append(a, 's', []), VALIDATION_FAILED);
      await refused(events.append(a, 's', [event(4), { type: 'e', data: [] as never }]), VALIDATION_FAILED);
      assert.equal((await events.bounds(a, 's')).last, 3, 'all or nothing');
    },
  },
  {
    name: 'a read without a limit returns the whole stream',
    async body({ storage: { events }, a }) {
      await events.append(a, 's', Array.from({ length: 1501 }, (_, index) => event(index + 1)));
      assert.deepEqual(numbers(await events.read(a, 's')), Array.from({ length: 1501 }, (_, index) => index + 1));
    },
  },
  {
    name: 'expectedSequence admits one of many concurrent appends, from two nodes',
    async body({ storage: { events }, another, a }) {
      const other = (await another()).storage.events;
      for (const expectedSequence of [0, 1, 2]) {
        const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => (index % 2 ? events : other).append(a, 's', [event(index)], { expectedSequence })));
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        for (const result of results) if (result.status === 'rejected') assert.equal(result.reason.code, CONFLICT);
      }
      assert.deepEqual((await events.read(a, 's')).map((item) => item.sequence), [1, 2, 3]);
      await refused(events.append(a, 'new', [event(1)], { expectedSequence: 5 }), CONFLICT);
      assert.deepEqual(await events.bounds(a, 'new'), { last: 0, firstRetained: 1 });
    },
  },
  {
    name: 'concurrent appends without a condition all land, each batch unbroken',
    async body({ storage: { events }, another, a }) {
      const other = (await another()).storage.events;
      const last = await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2 ? events : other).append(a, 's', [event(index), event(index), event(index)])));
      const all = await events.read(a, 's');
      assert.deepEqual(all.map((item) => item.sequence), Array.from({ length: 60 }, (_, index) => index + 1));
      for (const [index, sequence] of last.entries()) assert.deepEqual(numbers(all.slice(sequence - 3, sequence)), [index, index, index]);
    },
  },
  {
    name: 'trimming never lowers the last sequence or lets one be used again',
    async body({ storage: { events }, a }) {
      assert.equal(await events.trim(a, 'none', 5), 0);
      assert.deepEqual(await events.bounds(a, 'none'), { last: 0, firstRetained: 1 });
      await events.append(a, 's', [1, 2, 3, 4, 5].map(event));
      assert.equal(await events.trim(a, 's', 3), 2);
      assert.deepEqual(await events.bounds(a, 's'), { last: 5, firstRetained: 3 });
      assert.deepEqual((await events.read(a, 's')).map((item) => item.sequence), [3, 4, 5]);
      assert.equal(await events.trim(a, 's', 2), 0);
      assert.equal((await events.bounds(a, 's')).firstRetained, 3, 'an earlier trim point changes nothing');
      assert.equal(await events.trim(a, 's', 100), 3);
      assert.deepEqual(await events.bounds(a, 's'), { last: 5, firstRetained: 6 });
      await refused(events.append(a, 's', [event(6)], { expectedSequence: 0 }), CONFLICT);
      assert.equal(await events.append(a, 's', [event(6)], { expectedSequence: 5 }), 6);
      assert.deepEqual(await events.bounds(a, 's'), { last: 6, firstRetained: 6 });
    },
  },
];

export const changeCases: readonly CaseDefinition[] = [
  {
    name: 'a subscriber gets later events only, in order, once each, whichever node appends',
    async body({ storage: { events }, another, a }) {
      const other = (await another()).storage.events;
      await events.append(a, 's', [event(1)]);
      const heard: StoredEvent[] = [];
      const stop = await events.subscribe(a, 's', (item) => heard.push(item));
      for (let n = 2; n <= 21; n += 1) await (n % 2 ? events : other).append(a, 's', [event(n)]);
      await other.append(a, 'elsewhere', [event(99)]);
      await eventually(() => heard.length >= 20, 'twenty events arrive');
      assert.deepEqual(numbers(heard), Array.from({ length: 20 }, (_, index) => index + 2));
      await stop();
      await events.append(a, 's', [event(22)]);
      await settle();
      assert.equal(heard.length, 20, 'nothing arrives after stopping');
    },
  },
  {
    name: 'a listener runs in the flow of the tenant that subscribed, whoever appends; a throwing one hears the next event',
    async body({ storage: { events }, errors, another, a, b }) {
      const other = (await another()).storage.events;
      const flows: (string | undefined)[] = [];
      const stop = await withTenant(sampleTenant('tenant-a'), () =>
        events.subscribe(a, 's', () => {
          flows.push(tryCurrentTenantContext()?.tenant.id);
          if (flows.length === 1) throw new Error('listener failed');
        }));
      const outside = await events.subscribe(b, 's', () => flows.push(tryCurrentTenantContext()?.tenant.id ?? 'none'));
      await events.append(a, 's', [event(1)]);
      await eventually(() => flows.length === 1, 'the first event arrives');
      await other.append(a, 's', [event(2)]);
      await eventually(() => flows.length === 2, 'the second event arrives');
      await withTenant(sampleTenant('tenant-b'), () => events.append(b, 's', [event(3)]));
      await eventually(() => flows.length === 3, 'the event of the other tenant arrives');
      await stop();
      await outside();
      assert.deepEqual(flows, ['tenant-a', 'tenant-a', 'none']);
      assert.equal(errors.length, 1);
    },
  },
  {
    name: 'watch reports appends in any tenant by stream prefix, with no content and outside any flow',
    async body({ storage: { events }, platform, another, a, b, root }) {
      const other = (await another()).storage.events;
      await events.append(a, 'cfg/early', [event(1)]);
      const notices: ChangeNotice[] = [];
      const flows = new Set<unknown>();
      const stop = await platform.watch(root, 'cfg/', (notice) => {
        notices.push(notice);
        flows.add(tryCurrentTenantContext());
      });
      const all: ChangeNotice[] = [];
      const stopAll = await platform.watch(root, '', (notice) => all.push(notice));
      await events.append(a, 'cfg/x', [event(1), event(2)]);
      await withTenant(sampleTenant('tenant-b'), () => other.append(b, 'cfg/x', [event(1)]));
      await other.append(b, 'cf', [event(1)]);
      await eventually(() => notices.length >= 2 && all.length >= 3, 'the notices arrive');
      await settle();
      const byTenant = [...notices].sort((x, y) => (x.tenantId < y.tenantId ? -1 : 1));
      assert.deepEqual(byTenant, [{ tenantId: 'tenant-a', stream: 'cfg/x', sequence: 2 }, { tenantId: 'tenant-b', stream: 'cfg/x', sequence: 1 }]);
      assert.deepEqual(all.map((notice) => notice.stream).sort(), ['cf', 'cfg/x', 'cfg/x']);
      assert.deepEqual([...flows], [undefined]);
      await stop();
      await stopAll();
      await events.append(a, 'cfg/x', [event(3)]);
      await settle();
      assert.equal(notices.length, 2);
    },
  },
];
