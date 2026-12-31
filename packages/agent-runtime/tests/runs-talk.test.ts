/** Runs in a conversation: begun, asked, answered, left, and told of when the customer comes back; in both languages. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TurnResponse } from '@ameen/kernel';
import type { RunRecord } from '../src/runs/types.js';
import { PERSON_OPEN_RUNS, RUNS } from '../src/runs/store.js';
import { START, audits, press, pressOn, type HarnessOptions } from './harness.js';
import { DAY, HOUR, LEASE, MINUTE, PAUSE, SHOP, runBench, staff, type RunBench } from './runs-kit.js';

/** Every run there is, in the order they began. */
const runsOf = async (b: RunBench): Promise<RunRecord[]> => (await b.storage.documents.query(SHOP, RUNS, {})).items.map(({ value }) => value as unknown as RunRecord);
const only = async (b: RunBench): Promise<RunRecord> => {
  const all = await runsOf(b);
  assert.equal(all.length, 1);
  return all[0] as RunRecord;
};
const steps = (run: RunRecord): string[] => run.history.map(({ step, failed }) => (failed === undefined ? step : `${step}:${failed}`));
const say = async (b: RunBench, ...texts: string[]): Promise<TurnResponse> => {
  let last: TurnResponse | undefined;
  for (const text of texts) last = (await b.tell(text)).response;
  return last as TurnResponse;
};
const CANCEL = {
  id: 'drop', pack: 'shop', title: { en: 'Drop an order', ar: 'إلغاء الطلب' }, start: 'which', patterns: ['\\bdrop .{0,20}order\\b'],
  steps: [{ id: 'which', kind: 'ask', slots: [{ name: 'number', type: 'string', required: true, description: 'The order.', prompt: { en: 'Which one?', ar: 'أي واحد؟' } }], next: 'do' }, { id: 'do', kind: 'action', action: 'orders.cancel', arguments: { order: { from: '/which/number' } }, next: 'done', onFailure: 'person' }, { id: 'done', kind: 'end', text: { en: 'It is dropped.', ar: 'تم إلغاؤه.' } }, { id: 'person', kind: 'handoff', queue: 'service' }],
};
const bench = (options: HarnessOptions = {}): RunBench => runBench([PAUSE, CANCEL], options);
const total = (amount: number): HarnessOptions => ({ results: { 'orders.status': { id: 'ab-1001', state: 'shipped', total: amount } } });

for (const [locale, begin, yes, which, waits, done] of [['en', 'please pause my delivery', 'yes', 'Which order?', 'A member of staff has to decide on this first: Pause a delivery.', 'The parcel is back.'], ['ar', 'pause my delivery من فضلك', 'نعم', 'أي طلب؟', 'يجب أن يبتّ أحد الموظفين في هذا الطلب أولاً: إيقاف التوصيل.', 'عاد الطرد.']] as const) {
  test(`a whole run in a conversation (${locale}): asked, looked up, confirmed, approved by staff, carried out, and told`, async () => {
    const b = bench();
    const tell = async (text: string): Promise<TurnResponse> => (await b.tell(text, { locale })).response;
    const asked = await tell(begin);
    assert.equal(asked.status, 'needs_input');
    assert.match(asked.text, new RegExp(which.replace('?', '\\?')));
    const shown = await tell('ab-1001');
    assert.equal(shown.status, 'needs_confirmation');
    assert.match(shown.text, /order: ab-1001/, 'the customer sees the action with its values before staff do');
    assert.equal(audits(b, 'runtime.run.approval.asked').length, 0);
    const waiting = await tell(yes);
    assert.match(waiting.text, new RegExp(waits.replaceAll('.', '\\.')));
    const run = await only(b);
    assert.deepEqual([run.waitsFor, run.assent?.digest, run.wait?.digest, b.requests.map(({ actionId }) => actionId)], ['approval', b.digest('orders.pause', { order: 'ab-1001' }), run.assent?.digest, ['orders.list', 'orders.status']], 'the choices to offer, and the first step');
    assert.deepEqual([run.said, audits(b, 'runtime.run.assented').length], [[], 1], 'what was said is not kept to be said again');

    await b.runtime.runs.decide(SHOP, run.id, { principal: staff('sara'), digest: run.wait?.digest ?? '', accepted: true });
    await b.jobs();
    await b.runtime.runs.report(SHOP, run.id, { principal: staff('sara'), event: 'parcel-back' });
    await b.jobs();
    const back = (await b.tell('hello', { locale, sessionId: 's-1' })).response;
    assert.match(back.text, new RegExp(`${done.replace('.', '\\.')}`), 'told before the next answer');
    assert.equal((await tell('hello')).text.includes(done), false, 'and once');
    assert.equal((await b.storage.kv.list(SHOP, PERSON_OPEN_RUNS)).items.length, 0);
    assert.deepEqual([b.executed.get('orders.pause'), b.executed.get('orders.note')], [1, 1]);
    // Neither a token nor the session is in the run.
    assert.equal(b.storage.written().split('\n').some((line) => line.includes(RUNS) && /cfm_|"s-1"/.test(line)), false);
  });
}

test('values in the first message are taken, a wrong one is asked for again, and a write without an approval waits for a yes', async () => {
  const b = bench(total(50));
  const shown = await say(b, 'please pause the delivery of ab-1001');
  assert.equal(shown.status, 'needs_confirmation');
  const done = await say(b, 'yes');
  assert.deepEqual([b.executed.get('orders.pause'), done.receiptIds.length >= 1, (await only(b)).waitsFor], [1, true, 'event']);

  const other = bench();
  const again = await say(other, 'drop my order', 'yes');
  assert.equal(again.status, 'needs_input', 'a yes is no order number');
  assert.equal((await only(other)).waitsFor, 'customer');
  const chosen = (await other.tell(press('number', 'ab-1002'))).response;
  assert.equal(chosen.status, 'needs_confirmation');
});

test('the gateway’s own question goes to the customer, its token to the session and to no run; the yes is given once', async () => {
  const b = bench();
  const asked = await say(b, 'drop my order', 'ab-1001');
  assert.ok(asked.confirmation);
  const run = await only(b);
  assert.deepEqual([run.wait?.what, run.sending?.key.startsWith(`run:${run.id}:`), JSON.stringify(run).includes('cfm_')], ['presence', true, false]);
  const done = (await b.tell(pressOn(asked, 'confirm'))).response;
  assert.match(done.text, /It is dropped\./);
  assert.deepEqual([b.executed.get('orders.cancel'), b.confirmations.length, (await only(b)).outcome], [1, 1, { end: 'completed' }]);
  // The same press once more answers nothing.
  assert.match((await b.tell(pressOn(asked, 'confirm'))).response.text, /nothing waiting|no longer open/);
  assert.equal(b.executed.get('orders.cancel'), 1);
});

test('a no ends the run and is not handed over; so does "cancel"', async () => {
  for (const [words, status] of [[['drop my order', 'ab-1001', 'no'], 'closed'], [['drop my order', 'cancel'], 'asked'], [['pause my delivery', 'ab-1001', 'no'], 'shown']] as const) {
    const b = bench(total(50));
    const said = await say(b, ...words);
    assert.deepEqual([(await only(b)).outcome, said.status], [{ end: 'cancelled', reason: 'customer' }, 'answered'], status);
    assert.equal(b.executed.get('orders.cancel') ?? b.executed.get('orders.pause'), undefined);
    assert.doesNotMatch(said.text, /colleague|member of staff/);
  }
});

test('only the customer in person answers the question of a run', async () => {
  const b = bench(total(50));
  await say(b, 'pause my delivery', 'ab-1001');
  const other = await b.tell('yes', { actor: { kind: 'staff', id: 'omar', onBehalfOf: { kind: 'customer', id: 'cust-7' } } });
  assert.equal(other.response.status, 'refused');
  assert.equal(b.executed.get('orders.pause'), undefined);
  await say(b, 'yes');
  assert.equal(b.executed.get('orders.pause'), 1);
  // Nor does anybody but the customer begin one, or somebody nobody knows.
  for (const changes of [{ actor: { kind: 'staff' as const, id: 'omar' } }, { customer: { authLevel: 'anonymous' as const } }]) {
    const c = bench();
    await c.tell('drop my order', changes);
    assert.equal((await runsOf(c)).length, 0);
  }
});

test('a yes that came before the question was shown, or to a question that is no longer that, moves nothing', async () => {
  const b = bench(total(50));
  const shown = await say(b, 'pause my delivery', 'ab-1001');
  const early = await b.tell('yes', { receivedAt: new Date(START - 1000).toISOString() });
  assert.match(early.response.text, /before the question was shown/);
  // Staff end the run meanwhile: the card is still on the customer's screen.
  await b.runtime.runs.end(SHOP, (await only(b)).id, { principal: staff('omar'), reason: 'the customer called us' });
  const late = (await b.tell(pressOn(shown, 'confirm'))).response;
  assert.equal(b.executed.get('orders.pause'), undefined);
  assert.match(late.text, /no longer open/);
});

test('a message about something else ends a run nothing has happened for; one that is under way goes on, and asks again', async () => {
  const b = bench();
  const answer = await say(b, 'drop my order', 'opening hours');
  assert.match(answer.text, /09:00/);
  assert.deepEqual((await only(b)).outcome, { end: 'cancelled', reason: 'customer' });
  assert.equal((await say(b, 'opening hours')).text.includes('Which one?'), false);

  // After an approval it is under way: here the action itself is one the gateway always asks about.
  const both = runBench([{ ...PAUSE, steps: PAUSE.steps.map((step) => (step.id === 'do' ? { ...step, action: 'orders.cancel' } : step)) }]);
  await say(both, 'pause my delivery', 'ab-1001', 'yes');
  const run = await only(both);
  await both.runtime.runs.decide(SHOP, run.id, { principal: staff('sara'), digest: run.wait?.digest ?? '', accepted: true });
  await both.jobs();
  assert.deepEqual([(await only(both)).wait?.what, both.executed.get('orders.cancel')], ['presence', undefined], 'an approval does not stand for the customer');
  const back = await say(both, 'opening hours');
  assert.match(back.text, /09:00[\s\S]*Still waiting for your answer: Pause a delivery\.[\s\S]*order: ab-1001/);
  const more = await say(both, 'opening hours');
  assert.deepEqual([more.status, (await only(both)).waitsFor], ['needs_confirmation', 'customer']);
  await say(both, 'yes');
  assert.equal(both.executed.get('orders.cancel'), 1);
});

test('a step-up is asked for once: signed in anew the step is requested again, and otherwise it has failed', async () => {
  let level = 'no';
  const b = bench({ outcome: (request, first) => (request.actionId === 'orders.cancel' && level === 'no' ? { status: 'step_up_required', receiptId: 'rcpt-up', requiredAuthLevel: 'strong' as never } : first()) });
  const asked = await say(b, 'drop my order', 'ab-1001');
  assert.match(asked.text, /verify your identity again/);
  level = 'yes';
  assert.equal((await say(b, 'hello')).status, 'needs_confirmation');
  const never = bench({ outcome: (request, first) => (request.actionId === 'orders.cancel' ? { status: 'step_up_required', receiptId: 'rcpt-up', requiredAuthLevel: 'strong' as never } : first()) });
  await say(never, 'drop my order', 'ab-1001', 'hello');
  assert.deepEqual([(await only(never)).outcome, steps(await only(never))], [{ end: 'handed_off', queue: 'service' }, ['which', 'do:step_up_required', 'person']]);
});

test('another conversation of the same customer hears of the run, and one of another customer does not', async () => {
  const b = bench();
  await say(b, 'pause my delivery', 'ab-1001', 'yes');
  b.clock.advance(48 * HOUR);
  await b.jobs();
  assert.equal((await b.tell('hello', { sessionId: 's-9', customer: { id: 'cust-8', authLevel: 'authenticated' } })).response.text.includes('It took too long.'), false);
  assert.match((await b.tell('hello', { sessionId: 's-8' })).response.text, /About your earlier message: It took too long\./);
});

test('no more than five runs of a customer are open at once, and none begins in safe mode', async () => {
  const b = bench();
  for (let count = 0; count < 5; count += 1) await b.tell('drop my order', { sessionId: `s-${count + 10}` });
  assert.equal((await runsOf(b)).length, 5);
  assert.match((await b.tell('drop my order', { sessionId: 's-20' })).response.text, /several requests open/);
  assert.equal((await runsOf(b)).length, 5);
  const safe = bench();
  await safe.runtime.switches.set(SHOP, { mode: 'safe', by: { kind: 'staff', id: 'x' }, reason: 'test' });
  await say(safe, 'drop my order');
  assert.equal((await runsOf(safe)).length, 0);
});

test('whenever the node of a turn stops, the yes is carried out at most once, the run goes on by itself, and the customer hears how it stands', async () => {
  let stopped = 0;
  const seen = new Set<string>();
  for (let at = 1; at < 80; at += 1) {
    const b = bench(total(50));
    await say(b, 'pause my delivery', 'ab-1001');
    b.storage.failAt = b.storage.writes + at;
    b.storage.failHow = 'hang';
    let over = false;
    void b.tell('yes').finally(() => void (over = true));
    while (!over && b.storage.hung === 0) await new Promise((resolve) => setImmediate(resolve));
    if (b.storage.hung === 0) break;
    stopped += 1;
    const other = b.node({ nodeId: 'node-b' });
    b.clock.advance(LEASE);
    await b.jobs(other);
    const next = (await b.tell('hello', {}, other)).response;
    b.clock.advance(LEASE);
    await b.jobs(other);
    const run = await only(b);
    // Either the yes was taken, and then it is carried out once. Or it was not: then the customer is told to ask again, or, where the message never became a turn, "hello" is what came after the question.
    const state = run.waitsFor === 'event' ? 'taken' : run.waitsFor === 'customer' ? 'not taken' : run.outcome?.end;
    seen.add(String(state));
    assert.equal(b.executed.get('orders.pause') ?? 0, state === 'taken' ? 1 : 0, `stopped at write ${at}: ${state}`);
    assert.equal(['taken', 'not taken', 'cancelled'].includes(String(state)), true, `stopped at write ${at}: ${state}`);
    assert.notEqual(next.text, '');
  }
  assert.equal(stopped > 10, true, `${stopped}`);
  assert.equal(seen.has('taken') && seen.has('not taken'), true);
});

test('while nothing has happened, the question of a run is over with the conversation, quietly; once it is under way its customer is waited for seven days, and told', async () => {
  const b = bench();
  await say(b, 'drop my order', 'ab-1001');
  assert.equal((await b.tell('hello', { sessionId: 's-2' })).response.text.includes('Still waiting'), false, 'it belongs to the conversation that asked');
  b.clock.advance(15 * MINUTE);
  await b.jobs();
  assert.deepEqual([(await only(b)).outcome, (await only(b)).said], [{ end: 'expired' }, []]);
  assert.equal((await say(b, 'hello')).text.includes('time to answer'), false);

  const c = runBench([{ ...CANCEL, start: 'rest', steps: [{ id: 'rest', kind: 'wait', within: '1m', next: 'which' }, ...CANCEL.steps] }]);
  await say(c, 'drop my order');
  c.clock.advance(MINUTE);
  await c.jobs();
  assert.match((await c.tell('hello', { sessionId: 's-2' })).response.text, /Still waiting for your answer: Drop an order\.[\s\S]*Which one\?/);
  c.clock.advance(7 * DAY - 1);
  await c.jobs();
  assert.equal((await only(c)).waitsFor, 'customer');
  c.clock.advance(1);
  await c.jobs();
  assert.match((await say(c, 'hello')).text, /The time to answer is over/);
  assert.equal(b.executed.get('orders.cancel') ?? c.executed.get('orders.cancel'), undefined);
});

test('an amount the customer gave is compared as a number, however it was written', async () => {
  const send = (limit: number) => runBench([{ id: 'send', pack: 'shop', title: { en: 'Send' }, start: 'much', patterns: ['send money'], steps: [
    { id: 'much', kind: 'ask', slots: [{ name: 'amount', type: 'amount', required: true, description: 'How much.', prompt: { en: 'How much?' } }], next: 'size' }, { id: 'size', kind: 'branch', cases: [{ from: '/much/amount', op: 'gt', value: limit, next: 'big' }], next: 'small' },
    { id: 'big', kind: 'end', text: { en: 'Large.' } }, { id: 'small', kind: 'end', text: { en: 'Small.' } }, { id: 'x', kind: 'action', action: 'orders.pause', arguments: { order: { from: '/much/amount' } }, next: 'big', onFailure: 'big' }] }]);
  for (const [written, limit, said] of [['1,000.01', 1000, 'Large.'], ['1000', 1000, 'Small.'], ['\u0661\u0660\u0660\u0661', 1000, 'Large.'], ['999', 1000, 'Small.']] as const) assert.match((await say(send(limit), 'send money', written)).text, new RegExp(said), written);
  assert.match((await say(send(1000), 'send money', '1000.0000000000001')).text, /could not be completed/, 'a number too long to compare is no small one');
});
