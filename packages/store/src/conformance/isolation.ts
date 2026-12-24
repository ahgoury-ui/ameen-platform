import assert from 'node:assert/strict';
import { ErrorCodes, type LeasedJob, type StoragePort, type TenantScope } from '@ameen/kernel';
import { eventually, refused, settle, type CaseContext, type CaseDefinition } from './harness.js';

/*
 * The same names and ids in two tenants never meet. Each case gives both tenants the same keys with
 * different content, acts as one of them, and looks at both. tools/mutate-store-tenant-filters.mjs
 * removes every tenant filter in the adapters in turn and demands that a case here (or a forged
 * scope case) fails; a new filter that no case notices is reported there.
 */
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array | undefined): string => new TextDecoder().decode(data);
const event = (n: number): { type: string; data: { n: number } } => ({ type: 'e', data: { n } });
const LEASE = { workerId: 'w', leaseMs: 60_000 };

/** One job each, with the same id, queue and dedupe key. */
async function twinJobs({ storage, ids, a, b }: CaseContext): Promise<string> {
  const id = await storage.jobs.enqueue(a, { queue: 'q', payload: { of: 'a' }, dedupeKey: 'same' });
  ids.restart();
  assert.equal(await storage.jobs.enqueue(b, { queue: 'q', payload: { of: 'b' }, dedupeKey: 'same' }), id);
  return id;
}

async function leaseOne(storage: StoragePort, scope: TenantScope): Promise<LeasedJob> {
  const [job] = await storage.jobs.lease(scope, 'q', LEASE);
  assert.ok(job, 'a job was due');
  return job;
}

const recordCases: readonly CaseDefinition[] = [
  {
    name: 'kv: one key in two tenants holds two values with their own versions',
    async body({ storage: { kv }, a, b }) {
      for (const n of [1, 2, 3]) await kv.set(a, 'n', 'k', `a${n}`);
      assert.equal(await kv.get(b, 'n', 'k'), undefined);
      assert.equal(await kv.set(b, 'n', 'k', 'b1'), 1);
      assert.equal(await kv.set(b, 'n', 'k', 'b2', { ifVersion: 1 }), 2);
      assert.deepEqual([(await kv.get(a, 'n', 'k'))?.value, (await kv.get(a, 'n', 'k'))?.version], ['a3', 3]);
      assert.deepEqual([(await kv.get(b, 'n', 'k'))?.value, (await kv.get(b, 'n', 'k'))?.version], ['b2', 2]);
    },
  },
  {
    name: 'kv: deleting, listing and counting stay inside the tenant',
    async body({ storage: { kv }, a, b }) {
      await kv.set(a, 'n', 'only-a', 1);
      await kv.set(a, 'n', 'k', 'a');
      await kv.set(b, 'n', 'k', 'b');
      assert.equal(await kv.delete(b, 'n', 'only-a'), false);
      assert.deepEqual((await kv.list(b, 'n')).items.map((item) => item.value), ['b']);
      assert.deepEqual((await kv.list(b, 'n', { prefix: 'only' })).items, []);
      assert.equal(await kv.delete(b, 'n', 'k'), true);
      assert.deepEqual((await kv.list(a, 'n')).items.map((item) => item.key), ['k', 'only-a']);
      assert.equal(await kv.increment(a, 'n', 'c', 10), 10);
      assert.equal(await kv.increment(b, 'n', 'c', 1), 1);
      assert.equal(await kv.increment(a, 'n', 'c', 1), 11);
      assert.equal((await kv.get(b, 'n', 'c'))?.value, 1);
    },
  },
  {
    name: 'documents: one id in two tenants names two documents',
    async body({ storage: { documents }, a, b }) {
      await documents.put(a, 'c', 'd', { of: 'a' });
      await documents.put(a, 'c', 'd', { of: 'a2' });
      assert.equal(await documents.get(b, 'c', 'd'), undefined);
      assert.equal((await documents.put(b, 'c', 'd', { of: 'b' }, { ifVersion: 0 })).version, 1);
      assert.equal((await documents.put(b, 'c', 'd', { of: 'b2' })).version, 2);
      assert.deepEqual((await documents.get(a, 'c', 'd'))?.value, { of: 'a2' });
      assert.deepEqual((await documents.get(b, 'c', 'd'))?.value, { of: 'b2' });
      assert.equal(await documents.delete(b, 'c', 'd'), true);
      assert.equal(await documents.delete(b, 'c', 'd'), false);
      assert.deepEqual((await documents.get(a, 'c', 'd'))?.value, { of: 'a2' });
    },
  },
  {
    name: 'documents: queries see one tenant, with filters, order and cursors',
    async body({ storage: { documents }, a, b }) {
      for (const n of [1, 2, 3, 4]) {
        await documents.put(a, 'c', `d${n}`, { of: 'a', n, kind: 'x' });
        await documents.put(b, 'c', `d${n}`, { of: 'b', n: 10 - n, kind: 'x' });
      }
      const query = { where: { kind: 'x' }, orderBy: { field: 'n', direction: 'desc' }, limit: 3 } as const;
      for (const [scope, of, order] of [[a, 'a', ['d4', 'd3', 'd2', 'd1']], [b, 'b', ['d1', 'd2', 'd3', 'd4']]] as const) {
        const first = await documents.query(scope, 'c', query);
        assert.ok(first.cursor);
        const second = await documents.query(scope, 'c', { ...query, cursor: first.cursor });
        const items = [...first.items, ...second.items];
        assert.deepEqual(items.map((item) => item.id), order);
        assert.ok(items.every((item) => item.value['of'] === of));
        assert.equal((await documents.query(scope, 'c')).items.length, 4);
      }
    },
  },
  {
    name: 'events: one stream name in two tenants is two streams, for reading, bounds and trimming',
    async body({ storage: { events }, a, b }) {
      await events.append(a, 's', [event(1), event(2), event(3)]);
      assert.deepEqual(await events.read(b, 's'), []);
      assert.deepEqual(await events.bounds(b, 's'), { last: 0, firstRetained: 1 });
      assert.equal(await events.append(b, 's', [event(11), event(12)], { expectedSequence: 0 }), 2);
      assert.deepEqual((await events.read(b, 's')).map((item) => item.data['n']), [11, 12]);
      assert.equal(await events.trim(b, 's', 2), 1);
      assert.deepEqual(await events.bounds(a, 's'), { last: 3, firstRetained: 1 });
      assert.deepEqual(await events.bounds(b, 's'), { last: 2, firstRetained: 2 });
      assert.deepEqual((await events.read(a, 's')).map((item) => item.data['n']), [1, 2, 3]);
    },
  },
  {
    name: 'events: a subscriber hears its own tenant only',
    async body({ storage: { events }, a, b }) {
      const heard = { a: [] as unknown[], b: [] as unknown[] };
      const stops = [await events.subscribe(a, 's', (item) => heard.a.push(item.data['n'])), await events.subscribe(b, 's', (item) => heard.b.push(item.data['n']))];
      await events.append(a, 's', [event(1), event(2)]);
      await events.append(b, 's', [event(11)]);
      await eventually(() => heard.a.length >= 2 && heard.b.length >= 1, 'both subscribers hear their events');
      await settle();
      for (const stop of stops) await stop();
      assert.deepEqual(heard, { a: [1, 2], b: [11] });
    },
  },
  {
    name: 'blobs: one key in two tenants holds two objects',
    async body({ storage: { blobs }, a, b }) {
      await blobs.put(a, 'k', bytes('of a'));
      await blobs.put(a, 'only-a', bytes('x'));
      assert.equal(await blobs.get(b, 'k'), undefined);
      assert.equal(await blobs.delete(b, 'k'), false);
      await blobs.put(b, 'k', bytes('of b'));
      assert.equal(text((await blobs.get(a, 'k'))?.bytes), 'of a');
      assert.equal(text((await blobs.get(b, 'k'))?.bytes), 'of b');
      assert.deepEqual((await blobs.list(b)).items.map((item) => item.key), ['k']);
      assert.deepEqual((await blobs.list(b, { prefix: 'only' })).items, []);
      assert.equal(await blobs.delete(b, 'k'), true);
      assert.deepEqual((await blobs.list(a)).items.map((item) => item.key), ['k', 'only-a']);
    },
  },
];

const jobCases: readonly CaseDefinition[] = [
  {
    name: 'jobs: a tenant neither sees nor leases the jobs of another',
    async body({ storage: { jobs }, ids, a, b }) {
      const id = await jobs.enqueue(a, { queue: 'q', payload: { of: 'a' }, dedupeKey: 'same' });
      assert.equal(await jobs.get(b, id), undefined);
      assert.deepEqual(await jobs.lease(b, 'q', { ...LEASE, limit: 10 }), []);
      // The dedupe key of another tenant's unfinished job does not hold this one back.
      const own = await jobs.enqueue(b, { queue: 'q', payload: { of: 'b' }, dedupeKey: 'same' });
      assert.deepEqual((await jobs.get(b, own))?.payload, { of: 'b' });
      ids.restart();
      assert.deepEqual((await jobs.lease(b, 'q', { ...LEASE, limit: 10 })).map((job) => job.payload), [{ of: 'b' }]);
      assert.equal((await jobs.get(a, id))?.status, 'queued');
    },
  },
  {
    name: 'jobs: leasing and completing one of two jobs with the same id leaves the other alone',
    async body(context) {
      const { storage, a, b } = context;
      const id = await twinJobs(context);
      const job = await leaseOne(storage, a);
      assert.deepEqual(job.payload, { of: 'a' });
      const twin = await storage.jobs.get(b, id);
      assert.deepEqual([twin?.payload, twin?.status, twin?.attempts], [{ of: 'b' }, 'queued', 0]);
      await storage.jobs.complete(a, job);
      assert.equal((await storage.jobs.get(a, id))?.status, 'done');
      assert.equal((await storage.jobs.get(b, id))?.status, 'queued');
      assert.deepEqual((await leaseOne(storage, b)).payload, { of: 'b' });
    },
  },
  {
    name: 'jobs: failing, with and without a retry, touches one tenant',
    async body(context) {
      const { storage, clock, a, b } = context;
      const id = await twinJobs(context);
      const retryAt = new Date(clock.now() + 3_600_000).toISOString();
      await storage.jobs.fail(a, await leaseOne(storage, a), { error: 'later', retryAt });
      const twin = await storage.jobs.get(b, id);
      assert.deepEqual([twin?.status, twin?.runAt], ['queued', undefined]);
      const job = await leaseOne(storage, b);
      await storage.jobs.fail(b, job, { error: 'never' });
      assert.equal((await storage.jobs.get(b, id))?.status, 'failed');
      assert.equal((await storage.jobs.get(a, id))?.status, 'queued');
    },
  },
  {
    name: 'jobs: purging the finished jobs of one tenant leaves those of another, even with the same id',
    async body(context) {
      const { storage, clock, a, b } = context;
      const id = await twinJobs(context);
      await storage.jobs.complete(a, await leaseOne(storage, a));
      await storage.jobs.complete(b, await leaseOne(storage, b));
      clock.advance(1000);
      const createdBefore = new Date(clock.now()).toISOString();
      assert.equal(await storage.jobs.purge(a, { createdBefore }), 1);
      assert.equal(await storage.jobs.get(a, id), undefined);
      assert.deepEqual([(await storage.jobs.get(b, id))?.status, (await storage.jobs.get(b, id))?.payload], ['done', { of: 'b' }]);
      assert.equal(await storage.jobs.purge(a, { createdBefore }), 0);
      assert.equal(await storage.jobs.purge(b, { createdBefore }), 1);
    },
  },
  {
    name: 'jobs: a lease is worth nothing in another tenant, even for a job with the same id',
    async body(context) {
      const { storage: { jobs }, storage, a, b } = context;
      const id = await twinJobs(context);
      const job = await leaseOne(storage, a);
      const lease = { jobId: job.id, queue: job.queue, leaseToken: job.leaseToken, leaseExpiresAt: job.leaseExpiresAt };
      await refused(jobs.claimed(b, lease), ErrorCodes.CONFLICT, 'claimed');
      await refused(jobs.extend(b, job, 120_000), ErrorCodes.CONFLICT, 'extend');
      await refused(jobs.complete(b, job), ErrorCodes.CONFLICT, 'complete');
      await refused(jobs.fail(b, job, { error: 'x' }), ErrorCodes.CONFLICT, 'fail');
      assert.equal((await jobs.get(b, id))?.status, 'queued');
      assert.equal((await jobs.claimed(a, lease)).leaseExpiresAt, job.leaseExpiresAt);
    },
  },
];

const dispatchCases: readonly CaseDefinition[] = [
  {
    name: 'jobs: leasing for any tenant takes and closes exactly the jobs it reports, not their twins with the same id',
    async body({ storage: { jobs }, platform, ids, clock, a, b, root }) {
      const id = await jobs.enqueue(a, { queue: 'q', payload: {}, maxAttempts: 1 });
      clock.advance(1);
      ids.restart();
      assert.equal(await jobs.enqueue(b, { queue: 'q', payload: {}, maxAttempts: 5 }), id);
      const next = async (): Promise<string[]> => (await platform.leaseJobs(root, ['q'], LEASE)).map((item) => item.tenantId);
      assert.deepEqual(await next(), ['tenant-a']);
      assert.deepEqual([(await jobs.get(b, id))?.status, (await jobs.get(b, id))?.attempts], ['queued', 0]);
      // The last attempt of a ran out while b still waits: closing a's job must leave b's to be taken.
      clock.advance(LEASE.leaseMs);
      const later = await jobs.get(a, id);
      assert.equal(later?.status, 'failed');
      assert.deepEqual(await next(), ['tenant-b']);
      assert.deepEqual([(await jobs.get(b, id))?.status, (await jobs.get(b, id))?.attempts], ['leased', 1]);
      clock.advance(LEASE.leaseMs / 2);
      assert.deepEqual(await next(), []);
      assert.equal((await jobs.get(b, id))?.status, 'leased');
    },
  },
];

const vectorCases: readonly CaseDefinition[] = [
  {
    name: 'vectors: one collection name in two tenants is two collections, for writing, searching and deleting',
    async body({ storage: { vectors }, a, b }) {
      const query = { vector: [1, 0], topK: 10 };
      await vectors.upsert(a, 'c', [{ id: 'v', vector: [1, 0], metadata: { of: 'a' } }, { id: 'w', vector: [0, 1], metadata: { of: 'a' } }]);
      assert.deepEqual(await vectors.query(b, 'c', query), []);
      assert.equal(await vectors.delete(b, 'c', ['v', 'w']), 0);
      await vectors.upsert(b, 'c', [{ id: 'v', vector: [1, 0], metadata: { of: 'b' } }]);
      assert.deepEqual((await vectors.query(b, 'c', query)).map((match) => match.metadata), [{ of: 'b' }]);
      assert.deepEqual((await vectors.query(a, 'c', query)).map((match) => [match.id, match.metadata['of']]), [['v', 'a'], ['w', 'a']]);
      assert.equal(await vectors.delete(b, 'c', ['v']), 1);
      assert.equal((await vectors.query(a, 'c', query)).length, 2);
    },
  },
  {
    name: 'vectors: each tenant\'s collection has its own length',
    async body({ storage: { vectors }, a, b }) {
      const item = (vector: number[]): { id: string; vector: number[]; metadata: {} } => ({ id: 'v', vector, metadata: {} });
      await vectors.upsert(a, 'c', [item([1, 0, 0])]);
      await vectors.upsert(b, 'c', [item([1, 0])]);
      assert.equal((await vectors.query(a, 'c', { vector: [1, 0, 0], topK: 1 })).length, 1);
      assert.equal((await vectors.query(b, 'c', { vector: [1, 0], topK: 1 })).length, 1);
      // Emptied, the collection of b may take another length, although a's still has vectors.
      await vectors.delete(b, 'c', ['v']);
      assert.deepEqual(await vectors.query(b, 'c', { vector: [1, 0, 0, 0], topK: 1 }), []);
      await vectors.upsert(b, 'c', [item([1, 0, 0, 0])]);
      assert.equal((await vectors.query(a, 'c', { vector: [1, 0, 0], topK: 1 })).length, 1);
      assert.equal((await vectors.query(b, 'c', { vector: [1, 0, 0, 0], topK: 1 })).length, 1);
    },
  },
];

export const isolationCases: readonly CaseDefinition[] = [...recordCases, ...jobCases, ...dispatchCases, ...vectorCases];
