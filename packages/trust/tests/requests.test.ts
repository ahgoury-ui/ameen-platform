import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, canonicalJson, cryptoRegistry } from '@ameen/kernel';
import type { DataSubjectSource, LedgerRecord } from '../src/index.js';
import { DAY, STAFF, START, executedReceipt, fixture, rejectsWith, secondNode, type Fixture } from './helpers.js';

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
  const orders: DataSubjectSource = { name: 'orders', collect: async (_scope, subjectId) => [{ order: 'order:77/a', customer: subjectId }] };
  const f = await fixture({ sources: [orders] });
  await f.consent.draftVersion(f.shop, { purpose: 'support', version: 'v1', texts: { en: 'Text.' }, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: 'support', version: 'v1', actor: STAFF });
  await f.consent.grant(f.shop, { subjectId: 'cust-7', purpose: 'support', version: 'v1', locale: 'en', channel: 'web' });
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  await f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-2'), actor: { kind: 'customer', id: 'cust-8' } });

  const request = await f.requests.open(f.shop, OPEN);
  const { request: done, data } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.deepEqual(Object.keys(data ?? {}), ['consent', 'ledger', 'orders', 'requests']);
  assert.deepEqual((data?.['requests'] as { id: string; subjectId: string }[]).map((held) => [held.id, held.subjectId]), [[request.id, 'cust-7']], 'the register hands over what it holds itself');
  assert.deepEqual(data?.['orders'], [{ order: 'order:77/a', customer: 'cust-7' }]);
  assert.deepEqual((data?.['consent'] as { purpose: string }[]).map((given) => given.purpose), ['support']);
  const held = data?.['ledger'] as { kind: string; body: { type?: string; id?: string } }[];
  assert.deepEqual(held.map((item) => item.body.type ?? item.body.id), ['consent.granted', 'rcp-1'], 'the entry that names them by digest, and the receipt of their own action');
  assert.equal(done.status, 'completed');
  assert.deepEqual((done.outcome?.['sources'] as Record<string, unknown>)['orders'], { digest: cryptoRegistry.hash('sha-256', canonicalJson(data?.['orders'])) });
  assert.doesNotMatch(JSON.stringify(done.outcome), /order:77\/a/);
  const onLedger = JSON.stringify((await f.ledger.read(f.shop, { limit: 1000 })).records.filter((record) => String(record.body['type']).startsWith('dsr.')));
  assert.doesNotMatch(onLedger, /cust-7|order:77\/a/, 'the ledger names the request, not the person');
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
      ledger: { erased: 0, held: 1, retained: 'ledger records are evidence; they are removed by the retention schedule, not singly' },
      orders: { erased: 3 },
      requests: {
        erased: 0,
        held: 1,
        retained: 'requests are kept, with the identifier of the person and the notes, as the record that they were answered; the retention rule for requests removes them',
      },
    },
  });
  assert.equal(erased, 3);
  assert.deepEqual(await f.consent.recordsOf(f.shop, 'cust-7'), []);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.deepEqual((await types(f)).slice(-3), ['dsr.opened', 'dsr.fulfilment_started', 'dsr.completed']);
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

test('an erasure that fails half way and is repeated states what was really erased, on the request and on the ledger', async () => {
  let left = 3;
  let down = true;
  const orders: DataSubjectSource = { name: 'orders', collect: async () => [], erase: async () => [left, (left = 0)][0] as number };
  const mail: DataSubjectSource = { name: 'mail', collect: async () => [], erase: async () => (down ? Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE)) : 1) };
  const f = await fixture({ sources: [orders, mail] });
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  await rejectsWith(() => f.requests.fulfil(f.shop, request.id, { actor: STAFF }), ErrorCodes.UNAVAILABLE);
  const open = await f.requests.get(f.shop, request.id);
  assert.deepEqual([open?.status, open?.erasedSoFar], ['open', { orders: 3 }], 'what is gone is written down although the request is not complete');
  const failure = (await f.ledger.read(f.shop)).records.at(-1)?.body;
  assert.deepEqual([failure?.['type'], failure?.['data']], ['dsr.fulfilment_failed', { type: 'erasure', error: 'unavailable', erasedSoFar: { orders: 3 } }]);

  down = false;
  const { request: done } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  const sources = done.outcome?.['sources'] as Record<string, unknown>;
  assert.deepEqual([sources['orders'], sources['mail']], [{ erased: 3 }, { erased: 1 }], 'the second attempt found nothing left in orders, and the outcome still says three');
  assert.equal(done.erasedSoFar, undefined);
  const completed = (await f.ledger.read(f.shop)).records.at(-1)?.body['data'] as { sources: Record<string, unknown> };
  assert.deepEqual(completed.sources['orders'], { erased: 3 });
});

test('several sweeps at once record each overdue request once, and none of them fails', async () => {
  const f = await fixture();
  const ids: string[] = [];
  for (const subjectId of ['a', 'b', 'c']) ids.push((await f.requests.open(f.shop, { ...OPEN, subjectId })).id);
  f.clock.advance(31 * DAY);
  const other = await secondNode(f);
  const [mine, theirs] = await Promise.all([f.requests.sweepOverdue(f.shop), other.requests.sweepOverdue(f.shop)]);
  assert.deepEqual([...mine, ...theirs].map((request) => request.id).sort(), [...ids].sort(), 'each request was recorded by exactly one sweep');
  assert.deepEqual((await types(f)).filter((type) => type === 'dsr.overdue').length, 3);
  assert.deepEqual(await f.requests.sweepOverdue(f.shop), []);
  assert.ok((await f.requests.list(f.shop)).items.every((request) => request.overdueRecorded === true && request.overdueClaimedAt === undefined));

  // A sweep that stopped after taking a request on, before recording it: another one takes over, but not at once.
  const late = await f.requests.open(f.shop, { ...OPEN, subjectId: 'd', receivedAt: iso(START) });
  f.storage.failNext = { call: 'events.append', error: new PlatformError(ErrorCodes.UNAVAILABLE) };
  await rejectsWith(() => f.requests.sweepOverdue(f.shop), ErrorCodes.UNAVAILABLE);
  assert.deepEqual(await other.requests.sweepOverdue(f.shop), [], 'the first sweep may still be at work');
  f.clock.advance(15 * 60_000);
  assert.deepEqual((await other.requests.sweepOverdue(f.shop)).map((request) => request.id), [late.id]);
  assert.deepEqual((await types(f)).filter((type) => type === 'dsr.overdue').length, 4);
});

test('a note added while an erasure runs does not lose the count of what was erased', async () => {
  let left = 3;
  let meanwhile: (() => Promise<unknown>) | undefined;
  const orders: DataSubjectSource = {
    name: 'orders',
    collect: async () => [],
    erase: async () => {
      const erased = left;
      left = 0;
      await meanwhile?.();
      meanwhile = undefined;
      return erased;
    },
  };
  const f = await fixture({ sources: [orders] });
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  meanwhile = () => f.requests.note(f.shop, request.id, { text: 'the customer called', actor: STAFF });
  const done = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.deepEqual((done.request.outcome?.['sources'] as Record<string, unknown>)['orders'], { erased: 3 });
  assert.deepEqual(done.request.notes.map((note) => note.text), ['the customer called', 'completed']);
});

test('a request is carried out by one call: a second call and a rejection are refused while it runs, and it is completed once', async () => {
  let left = 3;
  let meanwhile: (() => Promise<unknown>) | undefined;
  const orders: DataSubjectSource = {
    name: 'orders',
    collect: async () => [],
    erase: async () => {
      const erased = left;
      left = 0;
      await meanwhile?.();
      return erased;
    },
  };
  const f = await fixture({ sources: [orders] });
  const other = await secondNode(f, { sources: [orders] });
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  const refused: string[] = [];
  meanwhile = async () => {
    meanwhile = undefined;
    await rejectsWith(() => other.requests.fulfil(f.shop, request.id, { actor: STAFF }), ErrorCodes.CONFLICT, 'a second call');
    await rejectsWith(() => other.requests.reject(f.shop, request.id, { reason: 'not ours', actor: STAFF }), ErrorCodes.CONFLICT, 'a rejection');
    refused.push('both');
  };
  const { request: done } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.deepEqual(refused, ['both']);
  assert.deepEqual([done.status, (done.outcome?.['sources'] as Record<string, unknown>)['orders'], done.fulfilmentClaimedAt], ['completed', { erased: 3 }, undefined]);
  assert.deepEqual((await types(f)).filter((type) => String(type).startsWith('dsr.')), ['dsr.opened', 'dsr.fulfilment_started', 'dsr.completed']);

  // Two calls at the same moment: one completes, the other is refused.
  const again = await f.requests.open(f.shop, OPEN);
  const both = await Promise.allSettled([f.requests.fulfil(f.shop, again.id, { actor: STAFF }), other.requests.fulfil(f.shop, again.id, { actor: STAFF })]);
  assert.deepEqual(both.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await types(f)).filter((type) => type === 'dsr.completed').length, 2);
});

test('a request that was closed while a call held it for too long is not completed on top: the call stops and says what it erased', async () => {
  let left = 3;
  let meanwhile: (() => Promise<unknown>) | undefined;
  const orders: DataSubjectSource = { name: 'orders', collect: async () => [], erase: async () => [left, (left = 0), await meanwhile?.()][0] as number };
  const f = await fixture({ sources: [orders] });
  const request = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  // The source takes longer than a claim lasts, and someone rejects the request meanwhile.
  meanwhile = async () => {
    meanwhile = undefined;
    f.clock.advance(15 * 60_000);
    await f.requests.reject(f.shop, request.id, { reason: 'withdrawn by the customer', actor: STAFF });
  };
  await rejectsWith(() => f.requests.fulfil(f.shop, request.id, { actor: STAFF }), ErrorCodes.CONFLICT);
  assert.equal((await f.requests.get(f.shop, request.id))?.status, 'rejected');
  const entries = (await f.ledger.read(f.shop)).records.map((record) => record.body);
  assert.deepEqual(entries.map((body) => body['type']), ['dsr.opened', 'dsr.fulfilment_started', 'dsr.rejected', 'dsr.fulfilment_failed']);
  assert.deepEqual(entries.at(-1)?.['data'], { type: 'erasure', error: 'conflict', erasedSoFar: { orders: 3 } });

  // The same when the source had nothing to erase, so that nothing was written to the request on the way: no completion is recorded.
  const empty = await f.requests.open(f.shop, { ...OPEN, type: 'erasure' });
  meanwhile = async () => {
    meanwhile = undefined;
    f.clock.advance(15 * 60_000);
    await f.requests.reject(f.shop, empty.id, { reason: 'withdrawn by the customer', actor: STAFF });
  };
  await rejectsWith(() => f.requests.fulfil(f.shop, empty.id, { actor: STAFF }), ErrorCodes.CONFLICT);
  assert.deepEqual((await types(f)).slice(-4), ['dsr.opened', 'dsr.fulfilment_started', 'dsr.rejected', 'dsr.fulfilment_failed']);
});
