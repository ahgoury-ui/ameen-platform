import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { PURGE_QUEUE, createRetention, verifyLedgerExport, type RetentionTarget } from '../src/index.js';
import { DAY, STAFF, START, appendEntries, executedReceipt, exportText, fixture, rejectsWith } from './helpers.js';

const iso = (ms: number): string => new Date(ms).toISOString();
const LEASE = { workerId: 'w', leaseMs: 60_000 };

test('without a schedule nothing is removed; a schedule is validated, versioned and recorded', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 3);
  f.clock.advance(4000 * DAY);
  assert.deepEqual(await f.retention.run(f.shop), { ran: false, removed: {}, failed: {} });
  assert.equal(f.stream().events.length, 3);
  assert.deepEqual(f.retention.targetNames(), ['consent', 'requests', 'jobs', 'ledger']);

  for (const bad of [{ ledger: 0 }, { ledger: 1.5 }, { ledger: 40_000 }, { nothing: 30 }, { ledger: '30' }]) {
    await rejectsWith(() => f.retention.setSchedule(f.shop, bad as never, STAFF), ErrorCodes.VALIDATION_FAILED, JSON.stringify(bad));
  }
  assert.equal(await f.retention.getSchedule(f.shop), undefined);
  const first = await f.retention.setSchedule(f.shop, { ledger: 365 }, STAFF);
  assert.deepEqual(first, { version: 1, rules: { ledger: 365 }, updatedAt: iso(START + 4000 * DAY), updatedBy: STAFF });
  const second = await f.retention.setSchedule(f.shop, { ledger: 730, consent: 30 }, STAFF);
  assert.equal(second.version, 2);
  assert.deepEqual(await f.retention.getSchedule(f.shop), second);
  assert.equal(await f.retention.getSchedule(f.hotel), undefined, 'a schedule belongs to one tenant');
  const changes = (await f.ledger.read(f.shop)).records.filter((record) => record.body['type'] === 'retention.schedule.changed');
  assert.deepEqual(changes.map((record) => record.body['data']), [{ rules: { ledger: 365 }, basedOn: 0 }, { rules: { ledger: 730, consent: 30 }, basedOn: 1 }]);
});

test('a run removes what each rule says is too old, reports it on the ledger, and leaves a ledger that verifies', async () => {
  const visits: [string, string][] = [];
  const sessions: RetentionTarget = { name: 'sessions', purge: async (_scope, before) => (visits.push(['sessions', before]), 7) };
  const f = await fixture({ targets: [sessions] });
  await f.retention.setSchedule(f.shop, { ledger: 30, sessions: 2, jobs: 5 }, STAFF);
  await appendEntries(f, f.shop, 3);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-old'));
  const done = await f.storage.jobs.enqueue(f.shop, { queue: 'mail', payload: {} });
  const [job] = await f.storage.jobs.lease(f.shop, 'mail', LEASE);
  await f.storage.jobs.complete(f.shop, job as never);
  const waiting = await f.storage.jobs.enqueue(f.shop, { queue: 'mail', payload: {}, runAt: iso(START + 400 * DAY) });
  f.clock.advance(40 * DAY);
  await appendEntries(f, f.shop, 2, 10);

  const run = await f.retention.run(f.shop);
  assert.deepEqual(run, { ran: true, scheduleVersion: 1, removed: { sessions: 7, jobs: 1, ledger: 5 }, failed: {} });
  assert.deepEqual(visits, [['sessions', iso(START + 38 * DAY)]]);
  assert.equal(await f.storage.jobs.get(f.shop, done), undefined);
  assert.equal((await f.storage.jobs.get(f.shop, waiting))?.status, 'queued', 'an unfinished job is never removed');
  const { records } = await f.ledger.read(f.shop);
  assert.deepEqual(records.map((record) => record.body['type'] ?? record.kind), ['policy.rules.changed', 'policy.rules.changed', 'retention.started', 'purge', 'checkpoint', 'retention.purged']);
  assert.deepEqual(records.at(-1)?.body['data'], { scheduleVersion: 1, removed: { sessions: 7, jobs: 1, ledger: 5 }, failed: {} });
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.deepEqual(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).findings, []);
  assert.equal(f.stream('demo-hotel').last, 0);
});

test('a target that fails is reported and does not stop the others', async () => {
  const broken: RetentionTarget = { name: 'sessions', purge: () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE)) };
  const f = await fixture({ targets: [broken] });
  await f.retention.setSchedule(f.shop, { ledger: 1, sessions: 1 }, STAFF);
  f.clock.advance(3 * DAY);
  const run = await f.retention.run(f.shop);
  assert.deepEqual(run, { ran: true, scheduleVersion: 1, removed: { ledger: 1 }, failed: { sessions: 'unavailable' } });
});

test('the purge job runs the schedule, queues the next day and is settled; a failed run is tried again', async () => {
  let fail = true;
  const flaky: RetentionTarget = { name: 'sessions', purge: async () => (fail ? Promise.reject(new Error('down')) : 2) };
  const f = await fixture({ targets: [flaky] });
  await f.retention.setSchedule(f.shop, { sessions: 1 }, STAFF);
  const id = await f.retention.schedulePurge(f.shop);
  assert.equal(await f.retention.schedulePurge(f.shop), id, 'one purge per tenant and day');
  const [first] = await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE);
  assert.equal(first?.id, id);
  assert.deepEqual((await f.retention.handlePurgeJob(f.shop, first as never)).failed, { sessions: 'internal' });
  const retried = await f.storage.jobs.get(f.shop, id);
  assert.deepEqual([retried?.status, retried?.runAt], ['queued', iso(START + 3_600_000)]);

  fail = false;
  f.clock.advance(3_600_000);
  const [second] = await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE);
  assert.deepEqual((await f.retention.handlePurgeJob(f.shop, second as never)).removed, { sessions: 2 });
  assert.equal((await f.storage.jobs.get(f.shop, id))?.status, 'done');
  assert.deepEqual(await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE), [], 'the next one is not due yet');
  f.clock.advance(DAY);
  const [next] = await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE);
  assert.equal(next?.runAt, iso(START + 3_600_000 + DAY));
  await rejectsWith(() => f.retention.handlePurgeJob(f.shop, { ...(next as object), queue: 'mail' } as never), ErrorCodes.VALIDATION_FAILED);
});

test('the purge goes on with an interval shorter than a day, and the next job is queued before this one is settled', async () => {
  const f = await fixture();
  const HOURS_6 = 6 * 3_600_000;
  const retention = createRetention({ storage: f.storage, ledger: f.ledger, targets: [], clock: f.clock, intervalMs: HOURS_6 });
  await retention.setSchedule(f.shop, {}, STAFF);
  await retention.schedulePurge(f.shop);
  for (let round = 1; round <= 5; round += 1) {
    const [job] = await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE);
    assert.ok(job, `a purge job is due in round ${round}`);
    await retention.handlePurgeJob(f.shop, job);
    assert.deepEqual(await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE), [], 'one job per interval');
    f.clock.advance(HOURS_6);
  }

  // Settling the job fails: the next one is queued already, so the chain of jobs does not end here.
  const [job] = await f.storage.jobs.lease(f.shop, PURGE_QUEUE, LEASE);
  f.storage.failNext = { call: 'jobs.complete', error: new PlatformError(ErrorCodes.UNAVAILABLE) };
  await rejectsWith(() => retention.handlePurgeJob(f.shop, job as never), ErrorCodes.UNAVAILABLE);
  const queued = [...f.storage.partition('demo-shop').jobs.values()].filter((stored) => stored.queue === PURGE_QUEUE && stored.status === 'queued');
  assert.deepEqual(queued.map((stored) => stored.runAt), [iso(START + 6 * HOURS_6)]);

  for (const intervalMs of [0, 59_999, 1.5 * HOURS_6 + 0.5, Number.NaN]) {
    assert.throws(() => createRetention({ storage: f.storage, ledger: f.ledger, targets: [], intervalMs }), { code: ErrorCodes.VALIDATION_FAILED }, String(intervalMs));
  }
});

test('a schedule that names the version it replaces is set only over that', async () => {
  const f = await fixture();
  await f.retention.setSchedule(f.shop, { jobs: 30 }, STAFF, { ifVersion: 0 });
  await rejectsWith(() => f.retention.setSchedule(f.shop, { jobs: 20 }, STAFF, { ifVersion: 0 }), ErrorCodes.CONFLICT);
  await f.retention.setSchedule(f.shop, { jobs: 20 }, STAFF, { ifVersion: 1 });
  assert.deepEqual((await f.retention.getSchedule(f.shop))?.rules, { jobs: 20 });
});
