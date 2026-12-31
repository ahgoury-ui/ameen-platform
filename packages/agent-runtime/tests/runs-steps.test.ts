/** Steps of a run with nobody there: what each kind does, what it keeps, and what it waits for. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome } from '@ameen/kernel';
import type { RunRecord } from '../src/runs/types.js';
import { audits, START } from './harness.js';
import { DAY, HOUR, MINUTE, PAUSE, SHOP, runBench, second, staff, type RunBench } from './runs-kit.js';

const ORDER = { order: 'ab-1001' };
const yesTo = (b: RunBench, action: string, step: string, args = ORDER): Pick<RunRecord, 'assent'> => ({ assent: { step, digest: b.digest(action, args), at: '2026-12-24T08:00:00.000Z' } });
const steps = (run: RunRecord): string[] => run.history.map(({ step, failed }) => (failed === undefined ? step : `${step}:${failed}`));
const flow = (id: string, list: readonly object[]): object => ({ id, pack: 'shop', title: { en: 'Refund' }, start: (list[0] as { id: string }).id, steps: list });

test('a run goes from step to step by itself: read, branch, approval, action, notification, event', async () => {
  const b = runBench();
  await b.begin('pause', { at: 'look', values: { which: ORDER }, ...yesTo(b, 'orders.pause', 'do') });
  await b.jobs();
  let run = await b.run();
  assert.deepEqual([steps(run), run.at, run.waitsFor], [['look', 'size'], 'ok', 'approval'], 'above 200 staff are asked first');
  // Of the result only what a later step reads is kept.
  assert.deepEqual(run.values, { which: ORDER, look: { total: 250.5 } });
  assert.equal(run.wait?.until, START + 48 * HOUR);
  const [asked] = audits(b, 'runtime.run.approval.asked');
  assert.deepEqual([asked?.data['covers'], asked?.data['action'], asked?.data['digest'], JSON.stringify(b.ledger).includes('ab-1001')], ['do', 'orders.pause', b.digest('orders.pause', ORDER), false]);

  await b.runtime.runs.decide(SHOP, 'run_1', { principal: staff('sara'), digest: run.wait?.digest ?? '', accepted: true });
  await b.jobs();
  run = await b.run();
  assert.deepEqual([steps(run), run.waitsFor, run.wait?.event], [['look', 'size', 'ok', 'do', 'tell'], 'event', 'parcel-back']);
  assert.deepEqual(b.requests.map(({ actionId }) => actionId), ['orders.status', 'orders.pause', 'orders.note']);
  // As whom it was asked for: the customer, known and not signed in, over no channel of theirs.
  for (const request of b.requests) {
    assert.deepEqual([request.customer, request.channel, request.principal, request.actor], [{ id: 'cust-7', authLevel: 'identified' }, { kind: 'workflow' }, undefined, { kind: 'agent', id: 'orders', onBehalfOf: { kind: 'customer', id: 'cust-7' } }]);
    assert.match(request.idempotencyKey, /^run:run_1:\d+:1$/);
    assert.notEqual(request.strategyLevel, 'L4');
  }
  const [decision] = run.decisions;
  assert.equal(b.ledger[(decision?.record ?? 0) - 1]?.type, 'runtime.run.approval.decided', 'the run names the record, which was there first');

  await b.runtime.runs.report(SHOP, 'run_1', { principal: staff('omar'), event: 'parcel-back' });
  await b.jobs();
  run = await b.run();
  assert.deepEqual([run.waitsFor, run.outcome, run.values, run.wait, run.assent, run.sending], ['ended', { end: 'completed' }, {}, undefined, undefined, undefined]);
  assert.deepEqual(run.said, ['A member of staff has to decide on this first: Pause a delivery.', 'Done: orders.pause.'.replace('orders.pause', 'Pause an order'), 'The parcel is back.']);
  assert.equal(run.receipts.length, 3);
});

test('the first case that holds is taken, and without one the way named next', async () => {
  for (const [total, way] of [[200, 'do'], [200.01, 'ok']] as const) {
    const b = runBench([PAUSE], { results: { 'orders.status': { total } } });
    await b.begin('pause', { at: 'look', values: { which: ORDER }, ...yesTo(b, 'orders.pause', 'do') });
    await b.jobs();
    assert.equal((await b.run()).history.some(({ step }) => step === 'do'), way === 'do', String(total));
  }
});

test('a comparison that cannot be made is not "no": the run ends for staff, and the action behind it is not asked for', async () => {
  for (const total of ['250', '****', null, undefined, { amount: 250 }]) {
    const b = runBench([PAUSE], { results: { 'orders.status': total === undefined ? { state: 'x' } : { total } } });
    await b.begin('pause', { at: 'look', values: { which: ORDER }, ...yesTo(b, 'orders.pause', 'do') });
    await b.jobs();
    const run = await b.run();
    assert.deepEqual([run.outcome, b.requests.length], [{ end: 'failed', reason: 'not_comparable' }, 1], JSON.stringify(total));
    assert.deepEqual(run.said, ['This could not be completed: Pause a delivery.']);
    assert.equal(audits(b, 'runtime.run.ended')[0]?.data['reason'], 'not_comparable');
  }
});

test('a wait for a time ends with it, one for an event takes the other way when it does not come, and an early event is kept', async () => {
  const wait = flow('w', [{ id: 'rest', kind: 'wait', within: '30m', next: 'come' }, { id: 'come', kind: 'wait', event: 'here', within: '2h', next: 'yes', onExpired: 'no' }, { id: 'yes', kind: 'end' }, { id: 'no', kind: 'handoff', queue: 'service' }]);
  const b = runBench([wait]);
  await b.begin('w');
  await b.jobs();
  b.clock.advance(30 * MINUTE - 1);
  await b.jobs();
  assert.equal((await b.run()).at, 'rest');
  b.clock.advance(1);
  await b.jobs();
  assert.equal((await b.run()).at, 'come');
  b.clock.advance(2 * HOUR);
  await b.jobs();
  assert.deepEqual([(await b.run()).outcome, steps(await b.run())], [{ end: 'handed_off', queue: 'service' }, ['rest', 'come:expired', 'no']]);

  const early = runBench([wait]);
  await early.begin('w');
  await early.jobs();
  await early.runtime.runs.report(SHOP, 'run_1', { principal: staff('omar'), event: 'here' });
  await assert.rejects(early.runtime.runs.report(SHOP, 'run_1', { principal: staff('omar'), event: 'else' }), { code: 'validation_failed' });
  await early.jobs();
  assert.equal((await early.run()).at, 'rest', 'an event does not cut another wait short');
  early.clock.advance(30 * MINUTE);
  await early.jobs();
  assert.deepEqual([(await early.run()).outcome, (await early.run()).events], [{ end: 'completed' }, []]);
});

test('a notification that is not sent holds nothing up, whatever the reason, and is no change that needs a yes', async () => {
  const told = flow('n', [{ id: 'tell', kind: 'notify', action: 'orders.note', arguments: { note: { value: 'ready' } }, next: 'end' }, { id: 'end', kind: 'end' }]);
  const error = { code: 'policy_denied' as const, message: 'no', retryable: false };
  const answers: [string, (() => ActionOutcome) | 'asks'][] = [['tell', () => ({ status: 'executed', receiptId: 'r', result: {} })], ['tell:policy_denied', () => ({ status: 'denied', receiptId: 'r', reasons: [], error })], ['tell:confirmation', 'asks'], ['tell:step_up_required', () => ({ status: 'step_up_required', receiptId: 'r', requiredAuthLevel: 'strong' as never })]];
  for (const [history, answer] of answers) {
    const b = runBench([told], answer === 'asks' ? { asks: ['orders.note'] } : { outcome: answer });
    await b.begin('n');
    await b.jobs();
    const run = await b.run();
    assert.deepEqual([run.outcome, run.history[0]?.failed === undefined ? 'tell' : `tell:${run.history[0].failed}`, b.requests.length], [{ end: 'completed' }, history, 1]);
  }
  // The mark is looked at again where it counts. Without it this is a change nobody said yes to.
  const plain = runBench([told]);
  plain.sections['tools'] = [];
  await plain.begin('n');
  await plain.jobs();
  assert.deepEqual([plain.requests.length, (await plain.run()).history[0]?.failed], [0, 'assent']);
});

test('what the gateway refuses goes the way of the failure; what it wants from the customer waits for them', async () => {
  const error = (code: string) => ({ code, message: 'no', retryable: false }) as never;
  const act = flow('a', [{ id: 'do', kind: 'action', action: 'orders.pause', arguments: { order: { value: 'ab-1001' } }, next: 'end', onFailure: 'person' }, { id: 'end', kind: 'end' }, { id: 'person', kind: 'handoff', queue: 'service' }]);
  const answers: [ActionOutcome | 'asks', string, string | undefined][] = [
    [{ status: 'denied', receiptId: 'r', reasons: [], error: error('policy_denied') }, 'ended', 'policy_denied'], [{ status: 'failed', receiptId: 'r', error: error('binding_missing') }, 'ended', 'binding_missing'],
    [{ status: 'escalated', receiptId: 'r' }, 'ended', 'escalated'], [{ status: 'failed', receiptId: 'r', error: error('credential_missing') }, 'customer', undefined],
    [{ status: 'step_up_required', receiptId: 'r', requiredAuthLevel: 'strong' as never }, 'customer', undefined], ['asks', 'customer', undefined],
  ];
  for (const [answer, waitsFor, failed] of answers) {
    const b = runBench([act], answer === 'asks' ? { asks: ['orders.pause'] } : { outcome: () => answer });
    await b.begin('a', yesTo(b, 'orders.pause', 'do'));
    await b.jobs();
    b.clock.advance(DAY);
    await b.jobs();
    const run = await b.run();
    assert.deepEqual([run.waitsFor, run.history[0]?.failed, b.requests.length, b.executed.size], [waitsFor, failed, 1, 0], JSON.stringify(answer));
    if (waitsFor === 'customer') assert.deepEqual([run.wait?.what, run.sending, run.wait?.until], ['presence', undefined, START + 7 * DAY]);
    // A question that waited for its answer is closed, and its token is nowhere.
    assert.equal(b.storage.written().includes('cfm_'), false);
    b.clock.advance(7 * DAY);
    await b.jobs();
    if (waitsFor === 'customer') assert.deepEqual([(await b.run()).outcome, b.requests.length], [{ end: 'expired' }, 1]);
  }
});

test('a second person asked for by policy is waited for, and without them the request is closed and has failed', async () => {
  const act = flow('a', [{ id: 'do', kind: 'action', action: 'orders.pause', arguments: { order: { value: 'ab-1001' } }, next: 'end', onFailure: 'person' }, { id: 'end', kind: 'end' }, { id: 'person', kind: 'handoff', queue: 'service' }]);
  const none = runBench([act], { asks: ['orders.pause'], outcome: (_request, asked) => second(asked(), START + HOUR) });
  await none.begin('a', yesTo(none, 'orders.pause', 'do'));
  for (let count = 0; count < 12; count += 1) {
    await none.jobs();
    assert.equal((await none.run()).waitsFor, 'second');
    none.clock.advance(5 * MINUTE);
  }
  await none.jobs();
  assert.deepEqual([(await none.run()).history[0]?.failed, none.requests.length], ['second_person', 1]);

  let done = false;
  const some = runBench([act], { asks: ['orders.pause'], outcome: (_request, asked) => second(asked(), START + HOUR), lookup: () => (done ? { state: 'settled', outcome: { status: 'executed', receiptId: 'rcpt-2', result: {} } } : { state: 'awaiting_confirmation' }) });
  await some.begin('a', yesTo(some, 'orders.pause', 'do'));
  await some.jobs();
  assert.equal((await some.run()).waitsFor, 'second');
  done = true;
  some.clock.advance(5 * MINUTE);
  await some.jobs();
  assert.deepEqual([(await some.run()).outcome, (await some.run()).receipts], [{ end: 'completed' }, ['rcpt-2']]);
});

test('a run is held to its times and sizes: what goes beyond ends it, and is said', async () => {
  const round = flow('r', [{ id: 'one', kind: 'say', text: { en: 'again' }, next: 'two' }, { id: 'two', kind: 'branch', cases: [{ from: '/look/x', op: 'eq', value: 1, next: 'end' }], next: 'one' }, { id: 'end', kind: 'end' }]);
  const b = runBench([round]);
  await b.begin('r', { values: { look: { x: 2 } } });
  await b.look();
  assert.equal((await b.run()).taken, 16, 'so many at one go');
  await b.jobs();
  assert.deepEqual([(await b.run()).outcome, (await b.run()).taken, (await b.run()).said.length], [{ end: 'failed', reason: 'too_many_steps' }, 200, 20]);

  const long = runBench([flow('l', [{ id: 'one', kind: 'wait', within: '80d', next: 'two' }, { id: 'two', kind: 'wait', within: '80d', next: 'end' }, { id: 'end', kind: 'end' }])]);
  await long.begin('l');
  await long.jobs();
  long.clock.advance(80 * DAY);
  await long.jobs();
  assert.equal((await long.run()).wait?.until, START + 90 * DAY);
  long.clock.advance(10 * DAY);
  await long.jobs();
  assert.deepEqual((await long.run()).outcome, { end: 'failed', reason: 'too_long' });

  const big = runBench([PAUSE], { results: { 'orders.status': { total: 'x'.repeat(5000) } } });
  await big.begin('pause', { at: 'look', values: { which: ORDER } });
  await big.jobs();
  assert.deepEqual([(await big.run()).outcome, (await big.run()).history[0]?.notKept], [{ end: 'failed', reason: 'not_comparable' }, true], 'it was read, and the branch has nothing to compare');
});

test('looking at a run leaves one job behind it, not more with every look', async () => {
  const b = runBench();
  b.storage.looks.length = 0;
  await b.begin('pause', { at: 'look', values: { which: ORDER }, ...yesTo(b, 'orders.pause', 'do') });
  await b.runtime.switches.set(SHOP, { mode: 'stopped', by: { kind: 'staff', id: 'x' }, reason: 'test' });
  for (let count = 0; count < 100; count += 1) {
    await b.jobs();
    b.clock.advance(MINUTE);
  }
  assert.equal(b.storage.looks.length <= 3, true, `${b.storage.looks.length} jobs`);
  assert.equal(b.requests.length, 0);
});
