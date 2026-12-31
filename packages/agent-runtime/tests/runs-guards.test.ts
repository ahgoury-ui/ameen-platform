/** A run is no way around a guard, and does nothing twice: the yes, the approval, the switch, consent, a node that stopped. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome, ConsentPort } from '@ameen/kernel';
import type { RunRecord } from '../src/runs/types.js';
import { ACTIONS, START, audits } from './harness.js';
import { DAY, HOUR, LEASE, MINUTE, PAUSE, SHOP, runBench, staff, type RunBench } from './runs-kit.js';

const ORDER = { order: 'ab-1001' };
const assentTo = (b: RunBench, action: string, args: Record<string, string> = ORDER): Pick<RunRecord, 'assent'> => ({ assent: { step: 'do', digest: b.digest(action, args), at: '2026-12-24T08:00:00.000Z' } });
const acting = (action = 'orders.pause') => ({ id: 'a', pack: 'shop', title: { en: 'Refund' }, start: 'do', steps: [{ id: 'do', kind: 'action', action, arguments: { order: { value: 'ab-1001' } }, next: 'end', onFailure: 'person' }, { id: 'end', kind: 'end' }, { id: 'person', kind: 'handoff', queue: 'service' }] });
const approved = async (changes: Partial<RunRecord> = {}): Promise<{ b: RunBench; run: RunRecord }> => {
  const b = runBench();
  await b.begin('pause', { at: 'ok', values: { which: ORDER }, ...assentTo(b, 'orders.pause'), ...changes });
  await b.jobs();
  return { b, run: await b.run() };
};
const decided = (b: RunBench, run: RunRecord, by = staff('sara'), accepted = true): Promise<void> => b.runtime.runs.decide(SHOP, run.id, { principal: by, digest: run.wait?.digest ?? '', accepted });

test('a write is not sent without the customer’s yes to exactly it: not without one, and not with one to another action or other values', async () => {
  const cases: [string, (b: RunBench) => Partial<RunRecord>][] = [['none', () => ({})], ['another value', (b) => assentTo(b, 'orders.pause', { order: 'ab-9999' })], ['another action', (b) => assentTo(b, 'orders.cancel')]];
  for (const [name, yes] of cases) {
    const b = runBench([acting()]);
    await b.begin('a', yes(b));
    await b.jobs();
    const run = await b.run();
    assert.deepEqual([b.requests.length, run.waitsFor, run.wait?.what, run.wait?.digest], [0, 'customer', 'assent', b.digest('orders.pause', ORDER)], name);
  }
  const right = runBench([acting()]);
  await right.begin('a', assentTo(right, 'orders.pause'));
  await right.jobs();
  assert.deepEqual([right.executed.get('orders.pause'), (await right.run()).assent], [1, undefined], 'and it is used up');
});

test('a write that is always asked about is not even sent while the customer is away, with or without a yes and an approval', async () => {
  const b = runBench([acting('orders.cancel')]);
  await b.begin('a', { ...assentTo(b, 'orders.cancel'), approved: { step: 'do', digest: b.digest('orders.cancel', ORDER) } });
  await b.jobs();
  assert.deepEqual([b.requests.length, (await b.run()).wait?.what], [0, 'presence']);
});

test('staff are asked only after the customer said yes, and decide on just what the customer said yes to', async () => {
  const without = runBench();
  await without.begin('pause', { at: 'ok', values: { which: ORDER } });
  await without.jobs();
  assert.deepEqual([(await without.run()).wait?.what, audits(without, 'runtime.run.approval.asked').length], ['assent', 0]);
  await assert.rejects(decided(without, await without.run()), { code: 'conflict' });

  const { b, run } = await approved();
  await assert.rejects(b.runtime.runs.decide(SHOP, 'run_1', { principal: staff('sara'), digest: b.digest('orders.pause', { order: 'ab-2' }), accepted: true }), { code: 'conflict' });
  await assert.rejects(b.runtime.runs.decide(SHOP, 'run_9', { principal: staff('sara'), digest: '', accepted: true }), { code: 'not_found' });
  // The action has another version when it is to be sent: both yeses were to something else.
  const at = ACTIONS.findIndex(({ id }) => id === 'orders.pause');
  const before = ACTIONS[at] as (typeof ACTIONS)[number];
  await decided(b, run);
  (ACTIONS as unknown as (typeof before)[])[at] = { ...before, version: '2' };
  try {
    await b.jobs();
  } finally {
    (ACTIONS as unknown as (typeof before)[])[at] = before;
  }
  assert.deepEqual([b.requests.length, (await b.run()).history.at(-2)], [0, { step: 'do', at: (await b.run()).startedAt, failed: 'changed' }]);
});

test('who may decide: staff with the permission, who is nobody the run counts as, and another person for each approval', async () => {
  const { b, run } = await approved({ persons: ['cust-7', 'person-ali'], decisions: [{ step: 'earlier', taken: 0, covers: 'x', digest: 'd', accepted: true, by: 'nora', persons: ['nora', 'person-nora'], record: 1, at: '' }] });
  b.denied.add('sara:actions.confirm');
  const wrong = [staff('sara'), staff('cust-7'), staff('ali', { responsible: { kind: 'staff', id: 'person-ali' } }), staff('nora'), staff('nora-2', { responsible: { kind: 'staff', id: 'person-nora' } }), staff('key', { kind: 'service' }), staff('omar', { tenantId: 'demo-hotel' as never })];
  for (const principal of wrong) await assert.rejects(decided(b, run, principal), { code: 'forbidden' }, principal.id);
  assert.equal(audits(b, 'runtime.run.refused').length, wrong.length, 'each on record');
  assert.equal((await b.run()).decisions.length, 1);
  await decided(b, run, staff('omar'));
  await assert.rejects(decided(b, run, staff('lina'), false), { code: 'conflict' }, 'it is decided once');
  await b.jobs();
  assert.equal(b.executed.get('orders.pause'), 1);
  // A runtime that was given nobody to ask takes no decision.
  const alone = runBench([PAUSE], { runtime: { identity: undefined as never } });
  await alone.begin('pause', { at: 'ok', values: { which: ORDER }, ...assentTo(alone, 'orders.pause') });
  await alone.jobs();
  await assert.rejects(decided(alone, await alone.run()), { code: 'forbidden' });
});

test('no answer is not a yes: a decision that comes too late is refused, and the run takes the way for that', async () => {
  const { b, run } = await approved();
  b.clock.advance(48 * HOUR);
  await assert.rejects(decided(b, run), { code: 'conflict' });
  await b.jobs();
  const ended = await b.run();
  assert.deepEqual([b.executed.size, ended.said.at(-1), audits(b, 'runtime.run.approval.expired').length], [0, 'It took too long.', 1]);
  const no = await approved();
  await decided(no.b, no.run, staff('sara'), false);
  await no.b.jobs();
  assert.deepEqual([no.b.executed.size, (await no.b.run()).said.at(-1)], [0, 'Staff did not agree.']);
});

test('the switch: stopped, no step begins; safe, nothing is written or asked and a yes is not taken; then it goes on by itself', async () => {
  for (const mode of ['stopped', 'safe'] as const) {
    const { b, run } = await approved();
    await b.runtime.switches.set(SHOP, { mode, by: { kind: 'staff', id: 'x' }, reason: 'test' });
    await assert.rejects(decided(b, run), { code: 'unavailable' });
    await b.runtime.switches.set(SHOP, { mode: 'normal', by: { kind: 'staff', id: 'x' }, reason: 'test' });
    await decided(b, run);
    await b.runtime.switches.set(SHOP, { mode, by: { kind: 'staff', id: 'x' }, reason: 'test' });
    await b.jobs();
    b.clock.advance(HOUR);
    await b.jobs();
    assert.equal(b.requests.length, 0, mode);
    await b.runtime.switches.set(SHOP, { mode: 'normal', by: { kind: 'staff', id: 'x' }, reason: 'test' });
    b.clock.advance(5 * MINUTE);
    await b.jobs();
    assert.equal(b.executed.get('orders.pause'), 1, mode);
  }
  // A no is taken at any time.
  const { b, run } = await approved();
  await b.runtime.switches.set(SHOP, { mode: 'stopped', by: { kind: 'staff', id: 'x' }, reason: 'test' });
  await decided(b, run, staff('sara'), false);
});

test('a workflow that was taken away, or an action it still needs, ends its runs before the next step; a registry that does not answer does not', async () => {
  const gone: [string, (b: RunBench) => void][] = [['disabled', (b) => void (b.sections['workflows'] = [])], ['action', (b) => void (b.sections['agents'] = (b.sections['agents'] as { id: string }[]).filter(({ id }) => id !== 'orders') as never)]];
  for (const [name, take] of gone) {
    const { b, run } = await approved();
    await decided(b, run);
    take(b);
    await b.jobs();
    const ended = await b.run();
    assert.deepEqual([ended.outcome, b.requests.length, ended.said.at(-1)], [{ end: 'withdrawn' }, 0, 'This has ended and will not go on: Pause a delivery.'], name);
  }
  const { b, run } = await approved();
  await decided(b, run);
  b.sections['agents'] = [];
  await assert.rejects(b.jobs());
  assert.equal((await b.run()).waitsFor, 'nobody', 'decided, and it has not gone on');
});

test('consent is asked for before every action, and what the packs change meanwhile does not change the steps of a run', async () => {
  const { b, run } = await approved();
  let granted = true;
  const consent = { check: async () => ({ granted }) } as unknown as ConsentPort;
  const node = b.node({ consent, requiredConsent: ['service'] });
  await decided(b, run);
  b.sections['workflows'] = [{ ...PAUSE, steps: PAUSE.steps.map((step) => (step.id === 'do' ? { ...step, action: 'orders.cancel' } : step)) }] as never;
  await b.jobs(node);
  assert.deepEqual(b.requests.map(({ actionId }) => actionId), ['orders.pause', 'orders.note']);
  granted = false;
  const second = await approved();
  await decided(second.b, second.run);
  await second.b.jobs(second.b.node({ consent, requiredConsent: ['service'] }));
  assert.deepEqual([second.b.requests.length, (await second.b.run()).history.find(({ step }) => step === 'do')?.failed], [0, 'consent']);
});

/** A node that stops at every write of the store in turn. Another takes the run up when the lease is over. */
test('whenever a node stops, the action is carried out once, and the run ends', async () => {
  let writes = 0;
  for (let at = 1; at < 60; at += 1) {
    const b = runBench([acting()]);
    await b.begin('a', assentTo(b, 'orders.pause'));
    b.storage.failAt = b.storage.writes + at;
    b.storage.failHow = 'hang';
    const before = b.storage.writes;
    let over = false;
    void b.look().finally(() => void (over = true));
    while (!over && b.storage.hung === 0) await new Promise((resolve) => setImmediate(resolve));
    if (b.storage.hung === 0) {
      writes = b.storage.writes - before;
      break;
    }
    for (let count = 0; count < 4; count += 1) {
      b.clock.advance(LEASE);
      await b.jobs(b.node({ nodeId: 'node-b' }));
    }
    assert.deepEqual([b.executed.get('orders.pause'), (await b.run()).outcome], [1, { end: 'completed' }], `stopped at write ${at}`);
  }
  assert.equal(writes >= 5, true, `${writes} writes`);
});

test('what nobody knows the end of is not sent again: the run waits for what staff record, and ends as not known without it', async () => {
  const stuck = (state: () => ActionOutcome | undefined) => runBench([acting()], {
    outcome: () => { throw new Error('the node stopped'); }, withdraw: () => ({ state: 'in_progress' }),
    lookup: () => { const outcome = state(); return outcome ? { state: 'settled', outcome } : { state: 'in_progress' }; },
  });
  let found: ActionOutcome | undefined;
  const b = stuck(() => found);
  await b.begin('a', assentTo(b, 'orders.pause'));
  await b.jobs();
  assert.deepEqual([(await b.run()).waitsFor, b.requests.length], ['outcome', 1]);
  b.clock.advance(DAY);
  await b.jobs();
  assert.equal(b.requests.length, 1);
  found = { status: 'executed', receiptId: 'rcpt-staff', result: { recordedByStaff: true } };
  b.clock.advance(HOUR);
  await b.jobs();
  assert.deepEqual([(await b.run()).outcome, (await b.run()).receipts], [{ end: 'completed' }, ['rcpt-staff']]);

  const never = stuck(() => undefined);
  await never.begin('a', assentTo(never, 'orders.pause'));
  await never.jobs();
  await assert.rejects(never.runtime.runs.end(SHOP, 'run_1', { principal: staff('omar'), reason: 'the customer called us' }), { code: 'conflict' });
  for (let hour = 0; hour <= 7 * 24; hour += 1) {
    never.clock.advance(HOUR);
    await never.jobs();
  }
  const ended = await never.run();
  assert.deepEqual([ended.outcome, never.requests.length], [{ end: 'unknown', reason: 'outcome_unknown' }, 1]);
  assert.match(ended.said.at(-1) ?? '', /not known/);
});

test('a request that is cut off three times has failed; a read is asked again', async () => {
  for (const [action, end] of [['orders.pause', 'person'], ['orders.status', 'person']] as const) {
    const b = runBench([acting(action)], { outcome: () => { throw new Error('gone'); } });
    await b.begin('a', assentTo(b, action));
    await b.jobs();
    const run = await b.run();
    assert.deepEqual([b.requests.length, new Set(b.requests.map(({ idempotencyKey }) => idempotencyKey)).size, run.history.map(({ step, failed }) => failed ?? step)], [3, 3, ['interrupted', end]]);
  }
});

test('an old request is asked about before anything is concluded: without a record it is not known, and not sent again', async () => {
  const b = runBench([acting()]);
  const sending = { step: 'do', taken: 0, attempt: 1, key: 'run:run_1:0:1', action: 'orders.pause', digest: b.digest('orders.pause', ORDER), args: ORDER, since: new Date(START - 25 * HOUR).toISOString() };
  await b.begin('a', { ...assentTo(b, 'orders.pause'), sending, tries: 1 });
  await b.jobs();
  assert.deepEqual([b.requests.length, (await b.run()).waitsFor], [0, 'outcome']);
});

test('two nodes that look at a run at the same moment carry the action out once', async () => {
  const b = runBench([acting()]);
  await b.begin('a', assentTo(b, 'orders.pause'));
  const looks = await Promise.all([b.look(), b.look(b.node({ nodeId: 'node-b' })), b.look(b.node({ nodeId: 'node-c' }))]);
  assert.deepEqual([looks.filter((one) => one === 'done').length, b.executed.get('orders.pause')], [1, 1]);
});

test('staff end a run: its request is closed first, its values go, and the customer is told', async () => {
  const { b } = await approved();
  await assert.rejects(b.runtime.runs.end(SHOP, 'run_1', { principal: staff('omar'), reason: 'short' }), { code: 'validation_failed' });
  b.denied.add('sara:conversations.handle');
  await assert.rejects(b.runtime.runs.end(SHOP, 'run_1', { principal: staff('sara'), reason: 'the customer called us' }), { code: 'forbidden' });
  await b.runtime.runs.end(SHOP, 'run_1', { principal: staff('omar'), reason: 'the customer called us' });
  const run = await b.run();
  assert.deepEqual([run.outcome, run.values, run.said.at(-1)], [{ end: 'cancelled', reason: 'staff' }, {}, 'This has ended and will not go on: Pause a delivery.']);
  await b.jobs();
  assert.equal(b.requests.length, 0);
  await assert.rejects(b.runtime.runs.end(SHOP, 'run_1', { principal: staff('omar'), reason: 'the customer called us' }), { code: 'conflict' });
});
