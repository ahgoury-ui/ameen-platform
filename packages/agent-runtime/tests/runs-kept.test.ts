/** What a run says of an action is what happened to it: a question nobody answered, a result that is too large, a workflow that is, and an index that outlives a removal. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome, JsonObject } from '@ameen/kernel';
import { PERSON_RUNS, RUNS } from '../src/runs/store.js';
import { BOUNDS, type RunRecord } from '../src/runs/types.js';
import { audits, pressOn, type HarnessOptions } from './harness.js';
import { DAY, MINUTE, SHOP, runBench, type RunBench } from './runs-kit.js';

const ORDER = { order: 'ab-1001' };
const acting = (action = 'orders.pause', rest: object[] = [], next = 'end') => ({ id: 'a', pack: 'shop', title: { en: 'Refund' }, start: 'do', patterns: ['refund please'], steps: [{ id: 'do', kind: 'action', action, arguments: { order: { value: 'ab-1001' } }, next, onFailure: 'person' }, ...rest, { id: 'end', kind: 'end' }, { id: 'person', kind: 'handoff', queue: 'service' }] });
const yes = (b: RunBench, action = 'orders.pause'): Pick<RunRecord, 'assent'> => ({ assent: { step: 'do', digest: b.digest(action, ORDER), at: '2026-12-24T08:00:00.000Z' } });
/** A run that is under way and whose customer has the gateway's question before them. */
async function asked(options: HarnessOptions = {}) {
  const b = runBench([acting('orders.cancel')], options);
  await b.begin('a', { ...yes(b, 'orders.cancel'), acted: true });
  await b.jobs();
  const shown = (await b.tell('hello')).response;
  const { sending, wait } = await b.run();
  assert.deepEqual([shown.confirmation !== undefined, sending !== undefined, wait?.what], [true, true, 'presence']);
  return { b, shown };
}

test('a question of the gateway that nobody answered was not sent: the run is over, also when the gateway has forgotten it', async () => {
  let forgotten = false;
  const { b } = await asked({ lookup: () => (forgotten ? { state: 'none' } : { state: 'awaiting_confirmation' }) });
  forgotten = true;
  b.clock.advance(7 * DAY + MINUTE);
  await b.jobs();
  const run = await b.run();
  assert.deepEqual([run.outcome, b.executed.size], [{ end: 'expired' }, 0]);
  assert.match(run.said.at(-1) ?? '', /The time to answer is over/);
  assert.doesNotMatch(run.said.join(' '), /not known/);
});

test('one the customer comes back to after days is asked anew, and is no unknown outcome', async () => {
  const { b } = await asked({ lookup: () => ({ state: 'none' }) });
  b.clock.advance(3 * DAY);
  const again = (await b.tell('hello', { sessionId: 's-2' })).response;
  assert.ok(again.confirmation, again.text);
  await b.tell(pressOn(again, 'confirm'), { sessionId: 's-2' });
  assert.deepEqual([b.executed.get('orders.cancel'), (await b.run()).outcome], [1, { end: 'completed' }]);
});

test('a yes that was given in the last moment and cut off stays unknown, and never becomes "expired"', async () => {
  let cut = false;
  const { b, shown } = await asked({ lookup: () => ({ state: cut ? 'none' : 'awaiting_confirmation' }), withdraw: () => ({ state: 'in_progress' }) });
  b.clock.advance(9 * MINUTE);
  // The node stops once the yes is on its way: what it wrote before that is all there is.
  const { storage } = b;
  const confirm = async (): Promise<ActionOutcome> => { storage.failAt = storage.writes + 1; throw new Error('the node stopped'); };
  const actions = { request: async () => assert.fail('nothing is sent anew'), confirm, lookup: async () => ({ state: cut ? 'none' : 'in_progress' }), withdraw: async () => ({ state: 'in_progress' }) } as never;
  await b.tell(pressOn(shown, 'confirm'), {}, b.node({ actions })).catch(() => undefined);
  storage.failAt = undefined;
  assert.equal((await b.run()).wait, undefined, 'the yes took the question away before it was sent');
  cut = true;
  const node = b.node({ actions });
  for (let day = 0; day <= 16; day += 1) {
    b.clock.advance(DAY);
    await b.jobs(node);
  }
  const run = await b.run();
  assert.equal(run.outcome?.end, 'unknown');
  assert.match(run.said.join(' '), /not known/);
});

const READS = { id: 'then', kind: 'notify', action: 'orders.note', arguments: { note: { from: '/do/text' } }, next: 'end' };

test('an action that was carried out stays carried out when its result is too large to keep, and a step that needs the value ends the run', async () => {
  const b = runBench([acting('orders.pause', [READS], 'then')], { results: { 'orders.pause': { text: 'x'.repeat(5000) } } });
  await b.begin('a', yes(b));
  await b.jobs();
  const run = await b.run();
  assert.deepEqual([b.executed.get('orders.pause'), run.acted, run.receipts.length, run.history[0]?.failed, run.history[0]?.notKept], [1, true, 1, undefined, true]);
  assert.deepEqual([run.outcome, b.executed.get('orders.note')], [{ end: 'failed', reason: 'value_missing' }, undefined]);
  assert.deepEqual(run.said, ['Done: Pause an order.', 'This has ended and will not go on: Refund.']);

  const other = { id: 'size', kind: 'branch', cases: [{ from: '/do/id', op: 'eq', value: 'other', next: 'then' }], next: 'end' };
  const c = runBench([acting('orders.pause', [other, READS], 'size')], { results: { 'orders.pause': { id: 'ab', text: 'x'.repeat(5000) } } });
  await c.begin('a', yes(c));
  await c.jobs();
  assert.deepEqual([(await c.run()).outcome, c.executed.get('orders.pause')], [{ end: 'completed' }, 1], 'nobody needed it');
});

test('a run with no room for the result keeps that it was carried out; one with no room to write what comes of a request sends none', async () => {
  const names = ['a', 'b', 'c', 'd'];
  const reads = names.map((name, index) => ({ from: `/do/${name}`, op: 'eq', value: 'none', next: 'end', index })).map(({ index: _index, ...one }) => one);
  const flow = acting('orders.pause', [{ id: 'size', kind: 'branch', cases: reads, next: 'end' }], 'size');
  const results = { 'orders.pause': Object.fromEntries(names.map((name) => [name, name.repeat(4000)])) };
  const pad = (chars: number): Pick<RunRecord, 'values'> => ({ values: { pad: { text: 'p'.repeat(chars) } as JsonObject } });
  const b = runBench([flow], { results });
  await b.begin('a', { ...yes(b), ...pad(BOUNDS.runChars - BOUNDS.roomChars - 3500) });
  await b.jobs();
  const run = await b.run();
  assert.deepEqual([b.executed.get('orders.pause'), run.acted, run.receipts.length, run.history[0]?.failed, run.history[0]?.notKept, run.outcome], [1, true, 1, undefined, true, { end: 'failed', reason: 'not_comparable' }]);
  assert.equal(run.said[0], 'Done: Pause an order.');
  const full = runBench([flow], { results });
  await full.begin('a', { ...yes(full), ...pad(BOUNDS.runChars - BOUNDS.roomChars) });
  await full.jobs();
  assert.deepEqual([full.requests.length, (await full.run()).outcome, (await full.run()).said], [0, { end: 'failed', reason: 'too_large' }, ['This could not be completed: Refund.']]);
});

test('a workflow that is larger than a run can hold does not begin, and nothing of it is written', async () => {
  const says = Array.from({ length: 18 }, (_, n) => ({ id: `s${n}`, kind: 'say', text: { en: 'x'.repeat(2000), ar: 'y'.repeat(2000) }, next: n === 17 ? 'end' : `s${n + 1}` }));
  const b = runBench([acting('orders.pause', says, 's0')]);
  b.storage.looks.length = 0;
  const { response } = await b.tell('refund please');
  assert.deepEqual([response.status, response.text], ['refused', 'This cannot be started here, and nothing was changed: Refund.']);
  assert.deepEqual([(await b.storage.documents.query(SHOP, RUNS, {})).items.length, b.storage.looks.length, (await b.storage.kv.list(SHOP, PERSON_RUNS)).items.length, b.requests.length], [0, 0, 0, 0]);
  assert.deepEqual([audits(b, 'runtime.run.started').length, audits(b, 'runtime.run.refused')[0]?.data['reason']], [0, 'too_large']);
  await assert.rejects(b.begin('a'), /too_large/, 'the store holds it to that as well');
  assert.equal(b.storage.looks.length, 0);
});

test('a turn that fails says that the outcome is not known only when a write or a yes was given to the gateway', async () => {
  const said = async (from: string[], text: string, options: HarnessOptions = {}): Promise<string[]> => {
    const texts: string[] = [];
    const flow = { ...acting('orders.pause'), start: 'which', steps: [{ id: 'which', kind: 'ask', slots: [{ name: 'order', type: 'string', required: true, description: 'The order.', prompt: { en: 'Which one?' } }], next: 'do' }, { ...acting('orders.pause').steps[0], arguments: { order: { from: '/which/order' } } }, ...acting('orders.pause').steps.slice(1)] };
    // The ledger stops at the record of the end of the turn, and the store at what is kept of the answer.
    for (const stops of ['ledger', 'store'] as const) {
      const b = runBench([flow], options);
      for (const one of from) await b.tell(one);
      const ledger = { append: async (_scope: unknown, entry: { type: string }) => {
        if (entry.type === 'runtime.turn.completed') {
          if (stops === 'ledger') throw new Error('the ledger stopped');
          b.storage.failAt = b.storage.writes + 3;
        }
        return { sequence: 1 } as never;
      } } as never;
      texts.push((await b.tell(text, {}, b.node({ ledger }))).response.text);
      b.storage.failAt = undefined;
    }
    return texts;
  };
  for (const text of await said([], 'refund please')) assert.match(text, /Nothing was changed/);
  for (const text of await said(['refund please'], 'ab-1001')) assert.match(text, /Nothing was changed/, 'only the question for a yes');
  assert.match((await said(['refund please', 'ab-1001'], 'yes'))[1] ?? '', /not known whether everything was carried out/);
  // The gateway asks about it too, and is given the yes the customer has just said.
  assert.match((await said(['refund please', 'ab-1001'], 'yes', { asks: ['orders.pause'] }))[1] ?? '', /not known whether everything was carried out/);
});

test('a question of the gateway is no write, and neither is a run that could not be written before anything was sent', async () => {
  for (const action of ['orders.cancel', 'orders.pause']) {
    // The gateway asks about the one; about the other the run asks itself, and the store does not take that state.
    const b = runBench([acting(action)]);
    const ledger = { append: async (_scope: unknown, { type }: { type: string }) => {
      if (type === 'runtime.turn.completed') b.storage.failAt = b.storage.writes + 3;
      return { sequence: 1 } as never;
    } } as never;
    const { put } = b.storage.documents;
    let puts = 0;
    if (action === 'orders.pause') b.storage.documents.put = async (...given: Parameters<typeof put>) => ((puts += 1) === 2 ? Promise.reject(new Error('the store stopped')) : put(...given)) as never;
    const { response } = await b.tell('refund please', {}, b.node({ ledger }));
    b.storage.failAt = undefined;
    assert.match(response.text, /Nothing was changed/, action);
    assert.equal(b.executed.size, 0);
  }
});

test('of all a run says while nobody is there the last is kept, in a bounded space', async () => {
  const says = Array.from({ length: 10 }, (_, n) => ({ id: `s${n}`, kind: 'say', text: { en: `${n}${'x'.repeat(1990)}` }, next: n === 9 ? 'end' : `s${n + 1}` }));
  const b = runBench([acting('orders.pause', says, 's0')]);
  await b.begin('a', yes(b));
  await b.jobs();
  const { said, outcome } = await b.run();
  assert.deepEqual([outcome, said.at(-1)?.[0], said.join('').length <= BOUNDS.saidChars, said.length], [{ end: 'completed' }, '9', true, 8]);
});

test('of two packs that name a workflow alike, the one that was asked for begins', async () => {
  const other = { ...acting('orders.note'), pack: 'gifts', title: { en: 'Another' }, patterns: ['something else'], steps: [{ id: 'do', kind: 'action', action: 'orders.note', arguments: { note: { value: 'x' } }, next: 'end', onFailure: 'end' }, { id: 'end', kind: 'end' }] };
  const b = runBench([other, acting('orders.pause')]);
  await b.tell('refund please');
  const [run] = (await b.runtime.runs.list(SHOP)).items;
  assert.equal(run?.workflow.title['en'], 'Refund');
});
