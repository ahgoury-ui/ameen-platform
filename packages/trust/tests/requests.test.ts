import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, canonicalJson, cryptoRegistry } from '@ameen/kernel';
import type { DataSubjectSource, LedgerRecord } from '../src/index.js';
import { DAY, STAFF, START, executedReceipt, fixture, rejectsWith, type Fixture } from './helpers.js';

const iso = (ms: number): string => new Date(ms).toISOString();
const OPEN = { subjectId: 'cust-7', type: 'access', channel: 'web', actor: STAFF } as const;
const types = async (f: Fixture): Promise<unknown[]> => (await f.ledger.read(f.shop, { limit: 1000 })).records.map((record: LedgerRecord) => record.body['type'] ?? record.kind);

test('the clock starts at receipt and gives thirty days: in time up to and including the deadline, overdue after it', async () => {
  const f = await fixture();
  const request = await f.requests.open(f.shop, OPEN);
  assert.deepEqual(request, { id: request.id, subjectId: 'cust-7', type: 'access', status: 'open', channel: 'web', receivedAt: iso(START), dueAt: iso(START + 30 * DAY), notes: [] });
  assert.match(request.id, /^dsr_/);
  assert.deepEqual(f.requests.clock(request), { state: 'running', remainingMs: 30 * DAY });
  f.clock.advance(30 * DAY - 1);
  assert.deepEqual(f.requests.clock(request), { state: 'running', remainingMs: 1 });
  f.clock.advance(1);
  assert.deepEqual(f.requests.clock(request), { state: 'running', remainingMs: 0 });
  assert.deepEqual(await f.requests.sweepOverdue(f.shop), [], 'at the deadline it is not yet late');
  f.clock.advance(1);
  assert.deepEqual(f.requests.clock(request), { state: 'overdue', overdueMs: 1 });

  // A request that arrived earlier by post is counted from when it arrived, and never from the future.
  const posted = await f.requests.open(f.shop, { ...OPEN, receivedAt: iso(START + 20 * DAY) });
  assert.equal(posted.dueAt, iso(START + 50 * DAY));
  await rejectsWith(() => f.requests.open(f.shop, { ...OPEN, receivedAt: iso(START + 31 * DAY) }), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.requests.open(f.shop, { ...OPEN, type: 'deletion' as never }), ErrorCodes.VALIDATION_FAILED);
  const quick = await fixture({ responseDays: 10 });
  assert.equal((await quick.requests.open(quick.shop, OPEN)).dueAt, iso(START + 10 * DAY));
});

test('after the deadline an unanswered request is marked overdue and recorded once; it can still be answered, late', async () => {
  const f = await fixture();
  const late = await f.requests.open(f.shop, OPEN);
  const working = await f.requests.open(f.shop, { ...OPEN, subjectId: 'cust-8' });
  await f.requests.assign(f.shop, working.id, { assignee: 'privacy-team', actor: STAFF });
  const answered = await f.requests.open(f.shop, { ...OPEN, subjectId: 'cust-9' });
  await f.requests.fulfil(f.shop, answered.id, { actor: STAFF });
  f.clock.advance(30 * DAY + 1);
  const fresh = await f.requests.open(f.shop, { ...OPEN, subjectId: 'cust-10' });

  const marked = await f.requests.sweepOverdue(f.shop);
  assert.deepEqual(marked.map((request) => request.id).sort(), [late.id, working.id].sort());
  assert.ok(marked.every((request) => request.overdueSince === iso(START + 30 * DAY)));
  assert.deepEqual(await f.requests.sweepOverdue(f.shop), [], 'recorded once');
  assert.equal((await types(f)).filter((type) => type === 'dsr.overdue').length, 2);
  assert.equal((await f.requests.get(f.shop, fresh.id))?.overdueSince, undefined);
  assert.deepEqual((await f.requests.list(f.shop, { status: 'open' })).items.map((request) => request.id), [late.id, fresh.id], 'soonest deadline first');

  const { request } = await f.requests.fulfil(f.shop, late.id, { actor: STAFF });
  assert.deepEqual([request.status, request.closedLate, request.overdueSince], ['completed', true, iso(START + 30 * DAY)]);
  assert.deepEqual(f.requests.clock(request), { state: 'closed', late: true });
  assert.deepEqual(f.requests.clock((await f.requests.get(f.shop, answered.id)) as never), { state: 'closed', late: false });
  await rejectsWith(() => f.requests.fulfil(f.shop, late.id, { actor: STAFF }), ErrorCodes.CONFLICT, 'already completed');
});

test('an access request collects from every source, hands the data to the caller and keeps only digests', async () => {
  const orders: DataSubjectSource = { name: 'orders', collect: async (_scope, subjectId) => [{ order: 'o-1', customer: subjectId }] };
  const f = await fixture({ sources: [orders] });
  await f.consent.draftVersion(f.shop, { purpose: 'support', version: 'v1', texts: { en: 'Text.' }, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: 'support', version: 'v1', actor: STAFF });
  await f.consent.grant(f.shop, { subjectId: 'cust-7', purpose: 'support', version: 'v1', locale: 'en', channel: 'web' });
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  await f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-2'), actor: { kind: 'customer', id: 'cust-8' } });

  const request = await f.requests.open(f.shop, OPEN);
  const { request: done, data } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.deepEqual(Object.keys(data ?? {}), ['consent', 'ledger', 'orders']);
  assert.deepEqual(data?.['orders'], [{ order: 'o-1', customer: 'cust-7' }]);
  assert.deepEqual((data?.['consent'] as { purpose: string }[]).map((given) => given.purpose), ['support']);
  const held = data?.['ledger'] as { kind: string; body: { type?: string; id?: string } }[];
  assert.deepEqual(held.map((item) => item.body.type ?? item.body.id), ['consent.granted', 'rcp-1'], 'the entry that names them by digest, and the receipt of their own action');
  assert.equal(done.status, 'completed');
  assert.deepEqual((done.outcome?.['sources'] as Record<string, unknown>)['orders'], { digest: cryptoRegistry.hash('sha-256', canonicalJson(data?.['orders'])) });
  assert.doesNotMatch(JSON.stringify(done.outcome), /o-1/);
  const onLedger = JSON.stringify((await f.ledger.read(f.shop, { limit: 1000 })).records.filter((record) => String(record.body['type']).startsWith('dsr.')));
  assert.doesNotMatch(onLedger, /cust-7|o-1/, 'the ledger names the request, not the person');
  assert.equal((await f.requests.fulfil(f.hotel, request.id, { actor: STAFF }).catch((error: PlatformError) => error.code)), 'not_found', 'a request belongs to one tenant');
});

test('an erasure erases where a source can, states what is kept and why, and leaves the ledger verifiable', async () => {
  let erased = 0;
  const orders: DataSubjectSource = { name: 'orders', collect: async () => [], erase: async () => (erased += 3) };
  const f = await fixture({ sources: [orders] });
  await f.consent.draftVersion(f.shop, { purpose: 'support', version: 'v1', texts: { en: 'Text.' }, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: 'support', version: 'v1', actor: STAFF });
  await f.consent.grant(f.shop, { subjectId: 'cust-7', purpose: 'support', version: 'v1', locale: 'en', channel: 'web' });
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  const { request: done, data } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.equal(data, undefined);
  assert.deepEqual(done.outcome, {
    sources: {
      consent: { erased: 1 },
      ledger: { erased: 0, retained: 'ledger records are evidence; they are removed by the retention schedule, not singly' },
      orders: { erased: 3 },
    },
  });
  assert.equal(erased, 3);
  assert.deepEqual(await f.consent.recordsOf(f.shop, 'cust-7'), []);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.deepEqual((await types(f)).slice(-2), ['dsr.opened', 'dsr.completed']);
});

test('if a source fails, the request is not completed and the failure is recorded', async () => {
  let down = true;
  const orders: DataSubjectSource = { name: 'orders', collect: async () => (down ? Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE)) : ['x']) };
  const f = await fixture({ sources: [orders] });
  const request = await f.requests.open(f.shop, OPEN);
  await rejectsWith(() => f.requests.fulfil(f.shop, request.id, { actor: STAFF }), ErrorCodes.UNAVAILABLE);
  assert.equal((await f.requests.get(f.shop, request.id))?.status, 'open');
  assert.equal((await types(f)).at(-1), 'dsr.fulfilment_failed');
  down = false;
  assert.equal((await f.requests.fulfil(f.shop, request.id, { actor: STAFF })).request.status, 'completed');
});

test('requests are assigned, noted, rejected with a reason, and closed ones leave with the retention schedule', async () => {
  const f = await fixture();
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'rectification' });
  const assigned = await f.requests.assign(f.shop, request.id, { assignee: 'privacy-team', actor: STAFF });
  assert.deepEqual([assigned.status, assigned.assignee, assigned.notes.length], ['in_progress', 'privacy-team', 1]);
  assert.equal((await f.requests.note(f.shop, request.id, { text: 'asked for proof of identity', actor: STAFF })).notes.length, 2);
  await rejectsWith(() => f.requests.fulfil(f.shop, request.id, { actor: STAFF }), ErrorCodes.VALIDATION_FAILED, 'a rectification needs a summary');
  const { request: done } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF, summary: 'address corrected in the order system' });
  assert.deepEqual(done.outcome, { sources: {}, summary: 'address corrected in the order system' });

  const other = await f.requests.open(f.shop, OPEN);
  const rejected = await f.requests.reject(f.shop, other.id, { reason: 'identity could not be confirmed', actor: STAFF });
  assert.deepEqual([rejected.status, rejected.outcome, rejected.closedLate], ['rejected', { rejected: 'identity could not be confirmed' }, false]);
  await rejectsWith(() => f.requests.assign(f.shop, other.id, { assignee: 'x', actor: STAFF }), ErrorCodes.CONFLICT);
  await rejectsWith(() => f.requests.note(f.shop, 'dsr_none', { text: 'x', actor: STAFF }), ErrorCodes.NOT_FOUND);

  const still = await f.requests.open(f.shop, OPEN);
  f.clock.advance(100 * DAY);
  assert.equal(await f.requests.purgeClosed(f.shop, iso(START + 50 * DAY)), 2);
  assert.deepEqual((await f.requests.list(f.shop)).items.map((item) => item.id), [still.id], 'an open request is never purged');
});
