import assert from 'node:assert/strict';
import { ErrorCodes, tenantIdOf, withTenant, type Job, type LeasedJob, type StoragePort, type TenantScope } from '@ameen/kernel';
import { refused, sampleTenant, type CaseDefinition } from './harness.js';

const { CONFLICT, VALIDATION_FAILED } = ErrorCodes;
const LEASE = { workerId: 'w1', leaseMs: 10_000 };

async function take({ jobs }: StoragePort, scope: TenantScope, limit = 1): Promise<LeasedJob> {
  const [job] = await jobs.lease(scope, 'q', { ...LEASE, limit });
  assert.ok(job, 'a job was due');
  return job;
}

export const jobCases: readonly CaseDefinition[] = [
  {
    name: 'a job is queued, leased once, completed and remembered',
    async body({ storage, storage: { jobs }, clock, a }) {
      const id = await jobs.enqueue(a, { queue: 'q', payload: { n: 1, text: '\u0000' }, maxAttempts: 3 });
      const at = new Date(clock.now()).toISOString();
      const queued: Job = { id, queue: 'q', payload: { n: 1, text: '\u0000' }, maxAttempts: 3, status: 'queued', attempts: 0, createdAt: at };
      assert.deepEqual(await jobs.get(a, id), queued);
      assert.deepEqual(await jobs.lease(a, 'other', LEASE), []);
      const job = await take(storage, a);
      assert.deepEqual(job, { ...queued, status: 'leased', attempts: 1, leaseToken: job.leaseToken, leaseExpiresAt: new Date(clock.now() + 10_000).toISOString() });
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      await jobs.complete(a, job);
      assert.equal((await jobs.get(a, id))?.status, 'done');
      await refused(jobs.complete(a, job), CONFLICT);
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      assert.equal(await jobs.get(a, 'job_none'), undefined);
    },
  },
  {
    name: 'a start or retry time names its zone and exists in the calendar; anything else is refused',
    async body({ storage, storage: { jobs }, a }) {
      const bad = ['2026-01-01T10:00:00', '2026-01-01', '2026-01-01T10:00:00+0200', '2026-01-01T10:00:00+02', '2026-02-30T10:00:00Z', '2026-13-01T10:00:00Z', '2025-02-29T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z',
        '2026-01-01T10:00:00+24:00', '2026-01-01 10:00:00Z', '2026-01-01T10:00Z', '1 January 2026 UTC', ' 2026-01-01T10:00:00Z', '', 1_767_261_600_000];
      for (const runAt of bad) await refused(() => jobs.enqueue(a, { queue: 'q', payload: {}, runAt: runAt as string }), VALIDATION_FAILED, String(runAt));
      const id = await jobs.enqueue(a, { queue: 'q', payload: {}, runAt: '2025-12-31T23:59:59.5+02:00' });
      assert.equal((await jobs.get(a, id))?.runAt, '2025-12-31T21:59:59.500Z');
      const job = await take(storage, a);
      for (const retryAt of bad) await refused(() => jobs.fail(a, job, { error: 'x', retryAt: retryAt as string }), VALIDATION_FAILED, String(retryAt));
      await jobs.fail(a, job, { error: 'x', retryAt: '2028-02-29T00:00:00-05:30' });
      assert.equal((await jobs.get(a, id))?.runAt, '2028-02-29T05:30:00.000Z');
    },
  },
  {
    name: 'an expired lease returns the job, and its old token can do nothing',
    async body({ storage, storage: { jobs }, clock, a }) {
      const id = await jobs.enqueue(a, { queue: 'q', payload: {} });
      const old = await take(storage, a);
      clock.advance(9_999);
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      clock.advance(1);
      assert.equal((await jobs.get(a, id))?.status, 'queued');
      await refused(jobs.complete(a, old), CONFLICT, 'expired, not yet leased again');
      const fresh = await take(storage, a);
      assert.equal(fresh.attempts, 2);
      assert.notEqual(fresh.leaseToken, old.leaseToken);
      const stale = { jobId: old.id, queue: 'q', leaseToken: old.leaseToken, leaseExpiresAt: old.leaseExpiresAt };
      await refused(jobs.claimed(a, stale), CONFLICT);
      await refused(jobs.extend(a, old, 1000), CONFLICT);
      await refused(jobs.fail(a, old, { error: 'x' }), CONFLICT);
      await refused(jobs.complete(a, old), CONFLICT);
      await jobs.complete(a, fresh);
    },
  },
  {
    name: 'extending moves the end of the lease and keeps the token',
    async body({ storage, storage: { jobs }, clock, a }) {
      await jobs.enqueue(a, { queue: 'q', payload: {} });
      const job = await take(storage, a);
      clock.advance(9_000);
      const extended = await jobs.extend(a, job, 10_000);
      assert.deepEqual([extended.leaseToken, extended.leaseExpiresAt, extended.attempts], [job.leaseToken, new Date(clock.now() + 10_000).toISOString(), 1]);
      clock.advance(9_000);
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      await jobs.complete(a, extended);
      await refused(jobs.extend(a, extended, 1000), CONFLICT);
    },
  },
  {
    name: 'failing retries at the asked time until attempts are used up',
    async body({ storage, storage: { jobs }, clock, a }) {
      const id = await jobs.enqueue(a, { queue: 'q', payload: {}, maxAttempts: 2 });
      const retryAt = new Date(clock.now() + 5_000).toISOString();
      await jobs.fail(a, await take(storage, a), { error: 'first \u0000', retryAt });
      assert.deepEqual([(await jobs.get(a, id))?.status, (await jobs.get(a, id))?.runAt], ['queued', retryAt]);
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      clock.advance(5_000);
      await jobs.fail(a, await take(storage, a), { error: 'second', retryAt: new Date(clock.now()).toISOString() });
      assert.equal((await jobs.get(a, id))?.status, 'failed');
      const other = await jobs.enqueue(a, { queue: 'q', payload: {} });
      await jobs.fail(a, await take(storage, a), { error: 'no retry asked' });
      assert.equal((await jobs.get(a, other))?.status, 'failed');
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
    },
  },
  {
    name: 'a job whose last lease ran out is failed, not delivered again, and does not hide the job behind it',
    async body({ storage, storage: { jobs }, clock, a }) {
      const poison = await jobs.enqueue(a, { queue: 'q', payload: { n: 1 }, maxAttempts: 1, dedupeKey: 'k' });
      await take(storage, a);
      clock.advance(10_000);
      assert.equal((await jobs.get(a, poison))?.status, 'failed');
      const next = await jobs.enqueue(a, { queue: 'q', payload: { n: 2 }, dedupeKey: 'k' });
      assert.notEqual(next, poison, 'a failed job no longer holds its dedupe key');
      assert.equal((await take(storage, a)).id, next);
      clock.advance(10_000);
      const second = await jobs.enqueue(a, { queue: 'q', payload: {}, maxAttempts: 1 });
      for (const expected of [next, second]) assert.equal((await take(storage, a)).id, expected);
      clock.advance(10_000);
      assert.equal((await take(storage, a, 5)).id, next);
      assert.equal((await jobs.get(a, second))?.status, 'failed');
    },
  },
  {
    name: 'purge removes finished jobs created before a time, of one queue or of all, and never an unfinished one',
    async body({ storage, storage: { jobs }, clock, a }) {
      const start = new Date(clock.now()).toISOString();
      const done = await jobs.enqueue(a, { queue: 'q', payload: {} });
      await jobs.complete(a, await take(storage, a));
      const failed = await jobs.enqueue(a, { queue: 'q', payload: {} });
      await jobs.fail(a, await take(storage, a), { error: 'x' });
      const ranOut = await jobs.enqueue(a, { queue: 'q', payload: {}, maxAttempts: 1 });
      await take(storage, a);
      const waiting = await jobs.enqueue(a, { queue: 'q', payload: {}, runAt: new Date(clock.now() + 86_400_000).toISOString() });
      const held = await jobs.enqueue(a, { queue: 'held', payload: {} });
      await jobs.lease(a, 'held', { workerId: 'w1', leaseMs: 3_600_000 });
      const elsewhere = await jobs.enqueue(a, { queue: 'other', payload: {} });
      const [other] = await jobs.lease(a, 'other', LEASE);
      assert.ok(other);
      await jobs.complete(a, other);
      clock.advance(10_000);
      const cut = new Date(clock.now()).toISOString();
      assert.equal(await jobs.purge(a, { createdBefore: start }), 0, 'nothing was created before the first job');
      assert.equal(await jobs.purge(a, { createdBefore: cut, queue: 'q' }), 3, 'done, failed, and the one whose last lease ran out');
      for (const id of [done, failed, ranOut]) assert.equal(await jobs.get(a, id), undefined);
      const late = await jobs.enqueue(a, { queue: 'q', payload: {} });
      await jobs.complete(a, await take(storage, a));
      assert.equal(await jobs.purge(a, { createdBefore: cut }), 1, 'the finished job of the other queue');
      assert.equal(await jobs.get(a, elsewhere), undefined);
      assert.deepEqual([(await jobs.get(a, waiting))?.status, (await jobs.get(a, held))?.status, (await jobs.get(a, late))?.status], ['queued', 'leased', 'done']);
      for (const createdBefore of ['2026-01-01', 'yesterday', '']) await refused(() => jobs.purge(a, { createdBefore }), VALIDATION_FAILED, createdBefore);
    },
  },
  {
    name: 'a dedupe key admits one unfinished job per queue, also from two nodes at once',
    async body({ storage, storage: { jobs }, another, a }) {
      const other = (await another()).storage.jobs;
      const ids = await Promise.all(Array.from({ length: 10 }, (_, n) => (n % 2 ? jobs : other).enqueue(a, { queue: 'q', payload: { n }, dedupeKey: 'k' })));
      assert.equal(new Set(ids).size, 1);
      assert.notEqual(await jobs.enqueue(a, { queue: 'q2', payload: {}, dedupeKey: 'k' }), ids[0]);
      const job = await take(storage, a);
      assert.equal(await jobs.enqueue(a, { queue: 'q', payload: {}, dedupeKey: 'k' }), job.id, 'leased is still unfinished');
      await jobs.complete(a, job);
      assert.notEqual(await jobs.enqueue(a, { queue: 'q', payload: {}, dedupeKey: 'k' }), job.id);
    },
  },
  {
    name: 'jobs wait for runAt, go oldest first, and a past runAt gains no priority',
    async body({ storage, storage: { jobs }, clock, a }) {
      const start = clock.now();
      const late = await jobs.enqueue(a, { queue: 'q', payload: {}, runAt: new Date(start + 5_000).toISOString() });
      const first = await jobs.enqueue(a, { queue: 'q', payload: {} });
      clock.advance(1_000);
      const jumper = await jobs.enqueue(a, { queue: 'q', payload: {}, runAt: '1999-01-01T00:00:00Z' });
      assert.equal((await take(storage, a)).id, first);
      assert.equal((await take(storage, a)).id, jumper);
      assert.deepEqual(await jobs.lease(a, 'q', LEASE), []);
      clock.set(start + 5_000);
      assert.equal((await take(storage, a)).id, late);
      await refused(jobs.enqueue(a, { queue: 'q', payload: {}, runAt: 'tomorrow' }), VALIDATION_FAILED);
    },
  },
  {
    name: 'a job redelivered after a crash goes behind those already waiting, so it cannot starve them',
    async body({ storage, storage: { jobs }, clock, a }) {
      const crasher = await jobs.enqueue(a, { queue: 'q', payload: {} });
      clock.advance(1);
      const waiting = await jobs.enqueue(a, { queue: 'q', payload: {} });
      assert.equal((await take(storage, a)).id, crasher);
      clock.advance(10_000);
      assert.equal((await take(storage, a)).id, waiting);
    },
  },
  {
    name: 'many workers on two nodes never hold one job at the same time',
    async body({ storage: { jobs }, another, a }) {
      const other = (await another()).storage.jobs;
      const ids = await Promise.all(Array.from({ length: 40 }, (_, n) => jobs.enqueue(a, { queue: 'q', payload: { n } })));
      const seen: string[] = [];
      const worker = async (queue: typeof jobs, workerId: string): Promise<void> => {
        for (;;) {
          const leased = await queue.lease(a, 'q', { workerId, leaseMs: 60_000, limit: 3 });
          if (leased.length === 0) return;
          seen.push(...leased.map((job) => job.id));
          for (const job of leased) await queue.complete(a, job);
        }
      };
      await Promise.all(Array.from({ length: 8 }, (_, n) => worker(n % 2 ? jobs : other, `w${n}`)));
      assert.deepEqual(seen.sort(), [...ids].sort());
    },
  },
];

export const platformJobCases: readonly CaseDefinition[] = [
  {
    name: 'leaseJobs hands out leases of any tenant without content, usable only in their tenant',
    async body({ storage: { jobs }, platform, ids, a, b, root }) {
      await jobs.enqueue(a, { queue: 'q', payload: { secret: 'a' } });
      ids.restart();
      await jobs.enqueue(b, { queue: 'q', payload: { secret: 'b' } });
      await jobs.enqueue(b, { queue: 'unasked', payload: {} });
      const leases = await platform.leaseJobs(root, ['q', 'empty'], { ...LEASE, limit: 10 });
      assert.deepEqual(leases.map((item) => item.tenantId).sort(), ['tenant-a', 'tenant-b']);
      assert.deepEqual([...new Set(leases.map((item) => item.lease.jobId))], ['job_000001']);
      assert.equal(JSON.stringify(leases).includes('secret'), false);
      for (const item of leases) {
        assert.deepEqual(Object.keys(item.lease).sort(), ['jobId', 'leaseExpiresAt', 'leaseToken', 'queue']);
        const [own, foreign] = item.tenantId === tenantIdOf(a) ? [a, b] : [b, a];
        await refused(jobs.claimed(foreign, item.lease), CONFLICT);
        await withTenant(sampleTenant(item.tenantId), async () => {
          const job = await jobs.claimed(own, item.lease);
          assert.deepEqual(job.payload, { secret: item.tenantId.at(-1) });
          assert.equal(job.leaseExpiresAt, item.lease.leaseExpiresAt);
          await jobs.complete(own, job);
        });
      }
      assert.deepEqual(await platform.leaseJobs(root, ['q'], LEASE), []);
      assert.deepEqual(await platform.leaseJobs(root, [], LEASE), []);
    },
  },
  {
    name: 'leaseJobs redelivers expired leases, closes used-up jobs, and takes the oldest first across tenants',
    async body({ storage: { jobs }, platform, clock, a, b, root }) {
      const once = await jobs.enqueue(a, { queue: 'q', payload: {}, maxAttempts: 1 });
      clock.advance(1);
      const again = await jobs.enqueue(b, { queue: 'q', payload: {} });
      const leased = async (): Promise<string[]> => (await platform.leaseJobs(root, ['q'], LEASE)).map((item) => item.lease.jobId);
      assert.deepEqual(await leased(), [once]);
      assert.deepEqual(await leased(), [again]);
      assert.deepEqual(await leased(), []);
      clock.advance(10_000);
      assert.deepEqual(await leased(), [again]);
      assert.equal((await jobs.get(a, once))?.status, 'failed');
      assert.equal((await jobs.get(b, again))?.attempts, 2);
    },
  },
  {
    name: 'a tenant with many jobs delays another, but cannot hold it back for good',
    async body({ storage: { jobs }, platform, clock, a, b, root }) {
      for (let n = 0; n < 10; n += 1) await jobs.enqueue(a, { queue: 'q', payload: {} });
      clock.advance(1);
      await jobs.enqueue(b, { queue: 'q', payload: {} });
      clock.advance(1);
      for (let n = 0; n < 10; n += 1) await jobs.enqueue(a, { queue: 'q', payload: {}, runAt: '1999-01-01T00:00:00Z' });
      const order = (await platform.leaseJobs(root, ['q'], { ...LEASE, limit: 11 })).map((item) => item.tenantId);
      assert.ok(order.includes(tenantIdOf(b)));
    },
  },
];
