/** Guards of a run that stand behind another one: each holds by itself, so that a fault in the first lets nothing through. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, type ConsentPort, type JsonObject } from '@ameen/kernel';
import type { RuntimeOptions } from '../src/index.js';
import { requestForRun } from '../src/gate.js';
import { digestOf } from '../src/runs/values.js';
import type { Caller } from '../src/types.js';
import { ACTIONS, audits, pressOn } from './harness.js';
import { HOUR, MINUTE, PAUSE, SHOP, runBench, staff, type RunBench } from './runs-kit.js';

const ORDER = { order: 'ab-1001' };
const yesTo = (b: RunBench): JsonObject => ({ step: 'do', digest: b.digest('orders.pause', ORDER), at: '2026-12-24T08:00:00.000Z' });
const atApproval = async (b: RunBench): Promise<void> => void (await b.begin('pause', { at: 'ok', values: { which: ORDER }, assent: yesTo(b) as never }));

test('the gate compares the yes that is kept with what would be sent, whatever the step made of it', async () => {
  const sent: string[] = [];
  const actionOf = (id: string) => ACTIONS.find((one) => one.id === id) as (typeof ACTIONS)[number];
  const caller = {
    options: { actions: { request: async (_scope: unknown, { actionId }: { actionId: string }) => (sent.push(actionId), { status: 'executed' }) } }, limits: { turnTimeoutMs: MINUTE }, scope: SHOP, tenant: { id: 'demo-shop' }, nobodyThere: true,
    view: { tools: new Map(), home: () => ({ agent: { id: 'orders', ceiling: 'L3' } }) }, modeNow: async () => 'normal', mode: 'normal', now: () => 0, attemptAt: 0, ceiling: 'L3', turnId: 'run_1', request: { customer: { id: 'cust-7' }, channel: { kind: 'workflow' }, sessionId: 'run_1' },
  } as unknown as Caller;
  const ask = async (id: string, args: JsonObject, yes?: string) => {
    const action = actionOf(id);
    return requestForRun(caller, { action, args, level: action.minStrategyLevel, agentId: 'orders', ...(yes === undefined ? {} : { yes }) }, 'key');
  };
  const pause = digestOf(cryptoRegistry, actionOf('orders.pause'), ORDER);
  for (const [id, args, yes] of [['orders.pause', ORDER, undefined], ['orders.pause', { order: 'ab-2' }, pause], ['orders.cancel', ORDER, digestOf(cryptoRegistry, actionOf('orders.cancel'), ORDER)]] as const) assert.deepEqual(await ask(id, args, yes), { status: 'held', reason: 'assent' }, id);
  assert.deepEqual(sent, []);
  assert.equal((await ask('orders.pause', ORDER, pause)).status, 'executed');
  assert.deepEqual(sent, ['orders.pause'], 'the yes to exactly this passes');
});

test('a decision after its time is not on record as one, and one that the ledger held up until then does not count', async () => {
  const late = runBench();
  await atApproval(late);
  await late.jobs();
  const shown = await late.run();
  late.clock.advance(48 * HOUR);
  const input = { principal: staff('sara'), digest: shown.wait?.digest ?? '', accepted: true };
  await assert.rejects(late.runtime.runs.decide(SHOP, shown.id, input), { code: 'conflict' });
  assert.equal(audits(late, 'runtime.run.approval.decided').length, 0);

  const slow = runBench();
  await atApproval(slow);
  await slow.jobs();
  slow.clock.advance(48 * HOUR - MINUTE);
  const ledger: RuntimeOptions['ledger'] = { append: async (_scope, entry) => {
    slow.ledger.push(entry);
    if (entry.type === 'runtime.run.approval.decided') slow.clock.advance(2 * MINUTE);
    return { sequence: slow.ledger.length } as never;
  } };
  await assert.rejects(slow.node({ ledger }).runs.decide(SHOP, shown.id, input), { code: 'conflict' });
  assert.deepEqual([audits(slow, 'runtime.run.approval.decided').length, (await slow.run()).decisions], [1, []]);
  await slow.jobs();
  assert.equal(slow.executed.get('orders.pause'), undefined);
});

test('in safe mode staff are not asked for an approval, and nothing is asked of the customer', async () => {
  for (const assented of [true, false]) {
    const b = runBench();
    await b.runtime.switches.set(SHOP, { mode: 'safe', by: { kind: 'staff', id: 'x' }, reason: 'test' });
    await b.begin('pause', { at: assented ? 'ok' : 'do', values: { which: ORDER }, ...(assented ? { assent: yesTo(b) as never } : {}) });
    await b.jobs();
    assert.deepEqual([(await b.run()).waitsFor, audits(b, 'runtime.run.approval.asked').length], ['nobody', 0]);
    await b.runtime.switches.set(SHOP, { mode: 'normal', by: { kind: 'staff', id: 'x' }, reason: 'test' });
    b.clock.advance(5 * MINUTE);
    await b.jobs();
    assert.equal((await b.run()).waitsFor, assented ? 'approval' : 'customer');
  }
});

test('a consent that cannot be read is neither a yes nor a no: nothing is sent, and it is asked for again later', async () => {
  const b = runBench();
  await b.begin('pause', { at: 'do', values: { which: ORDER }, assent: yesTo(b) as never });
  let away = true;
  const consent = { check: async () => { if (away) throw new Error('away'); return { granted: true }; } } as unknown as ConsentPort;
  const node = b.node({ consent, requiredConsent: ['service'] });
  await b.jobs(node);
  assert.deepEqual([b.requests.length, (await b.run()).at, (await b.run()).waitsFor], [0, 'do', 'nobody']);
  away = false;
  b.clock.advance(5 * MINUTE);
  await b.jobs(node);
  assert.equal(b.executed.get('orders.pause'), 1);
});

test('a yes to a question the run does not ask any more is no yes to the one it asks now', async () => {
  const b = runBench([PAUSE], { results: { 'orders.status': { id: 'ab-1001', state: 'shipped', total: 50 } } });
  await b.tell('pause my delivery');
  const shown = (await b.tell('ab-1001')).response;
  const [run] = await b.runtime.runs.list(SHOP).then(({ items }) => items);
  const kept = await b.store.read(SHOP, run?.id ?? '');
  assert.ok(kept?.record.wait);
  await b.store.note(SHOP, kept, { ...kept.record, wait: { ...kept.record.wait, digest: b.digest('orders.pause', { order: 'ab-2' }) } });
  const late = (await b.tell(pressOn(shown, 'confirm'))).response;
  assert.match(late.text, /no longer open/);
  assert.deepEqual([audits(b, 'runtime.run.assented').length, b.executed.get('orders.pause')], [0, undefined]);
});
