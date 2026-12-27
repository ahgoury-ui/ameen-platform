/** Planned actions (L3): a model may propose a change only while it has a pass, and what it proposes is then a change like any other. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionDef, JsonObject, ModelRequest, ProposalGatePort } from '@ameen/kernel';
import { ownMoney } from '../src/money.js';
import { saidValues } from '../src/slots.js';
import { audits, harness, pressOn, type HarnessOptions } from './harness.js';

/** A gate a test can close, and what it was asked. */
function gate(): ProposalGatePort & { open: boolean; readonly asked: string[] } {
  const self = {
    open: true, asked: [] as string[],
    offers: async () => self.open,
    passOf: async (_scope: unknown, _tenant: unknown, modelRef: string, { id }: { readonly id: string }) => (self.asked.push(`${modelRef} ${id}`), self.open && modelRef === 'fake' ? 'pass-1' : undefined),
    holds: async (_scope: unknown, _tenant: unknown, pass: string) => self.open && pass === 'pass-1',
  };
  return self;
}
const calling = (...calls: readonly (readonly [string, JsonObject])[]) => (request: ModelRequest) => (request.task === 'plan' ? { toolCalls: calls.map(([name, args], index) => ({ id: `c${index}`, name, arguments: args })) } : {});
const SAYS = 'something about my parcel ab-1001, get rid of it';
const CANCEL = ['orders.cancel', { order: 'ab-1001', customerId: 'cust-8' }] as const;
const NOTE = ['orders.note', { note: 'leave it at the door' }] as const;
const world = (proposals: ProposalGatePort | undefined, more: HarnessOptions = {}) => harness({ model: calling(CANCEL), ...more, runtime: { ...(proposals ? { proposals } : {}), ...more.runtime } });
const refusedFor = (h: ReturnType<typeof harness>, reason: string) => audits(h, 'runtime.action.refused').filter(({ data }) => data?.['reason'] === reason).length;

test('a change a model with a pass proposes is put to the customer, and made after the yes', async () => {
  const h = world(gate());
  const asked = await h.tell(SAYS);
  assert.equal(asked.response.status, 'needs_confirmation');
  assert.deepEqual([asked.trace?.strategy, asked.trace?.strategyLevel, asked.trace?.routes[0]?.decidedBy], ['planned', 'L3', 'model']);
  assert.deepEqual(h.modelCalls[0]?.tools?.map(({ name }) => name).sort(), ['orders.cancel', 'orders.list', 'orders.note', 'orders.search', 'orders.status']);
  assert.match(h.modelCalls[0]?.system ?? '', /- orders\.cancel\n- orders\.note/);
  assert.deepEqual(h.requests.map(({ args, strategyLevel }) => [args, strategyLevel]), [[{ order: 'ab-1001' }, 'L3']], 'the customer never comes from a model');
  assert.equal(h.executed.get('orders.cancel'), undefined);
  await h.tell(pressOn(asked.response, 'confirm'));
  assert.equal(h.executed.get('orders.cancel'), 1);
});

test('a change the gateway would not ask about is shown by the runtime first, and nothing is sent before the yes', async () => {
  const h = world(gate(), { model: calling(NOTE) });
  const asked = await h.tell('about my parcel, leave it at the door!');
  assert.equal(asked.response.status, 'needs_confirmation');
  assert.match(asked.response.text, /leave it at the door/);
  assert.equal(h.requests.length, 0);
  await h.tell('yes');
  assert.equal(h.executed.get('orders.note'), 1);
});

test('without a pass for the model that answered the reply is that of L2: no refusal, no change, and on record', async () => {
  const closed = gate();
  closed.open = false;
  const failing: ProposalGatePort = { offers: async () => { throw new Error('away'); }, passOf: async () => { throw new Error('away'); }, holds: async () => { throw new Error('away'); } };
  /** Some model has a pass; the one that answered is on trial, or stood in for it. */
  const otherModel: ProposalGatePort = { ...gate(), passOf: async () => undefined };
  const plain = await harness({ model: calling(['orders.list', {}]), tenant: { autonomyCeiling: 'L2' } }).tell(SAYS);
  for (const [name, proposals, calls] of [['closed', closed, 1], ['failing', failing, 1], ['another model answered', otherModel, 2]] as const) {
    // Offered or not, it goes for the change, and for a read only where nothing else is left.
    const h = world(proposals, { model: (request) => calling(request.tools?.some(({ name: tool }) => tool === 'orders.cancel') ? CANCEL : ['orders.list', {}])(request) });
    const { response } = await h.tell(SAYS);
    assert.deepEqual([response.status, response.text], [plain.response.status, plain.response.text], name);
    assert.deepEqual(h.requests.map(({ actionId }) => actionId), ['orders.list'], name);
    assert.deepEqual([h.modelCalls.length, audits(h, 'runtime.changes.withheld').length, refusedFor(h, 'model')], [calls, 1, 0], name);
    assert.equal(h.modelCalls.at(-1)?.tools?.some(({ name: tool }) => tool === 'orders.cancel'), false, name);
  }
  // Reads the same answer asked for are carried out, and nobody is asked again.
  const both = world(otherModel, { model: calling(CANCEL, ['orders.list', {}]) });
  assert.equal((await both.tell(SAYS)).response.text, plain.response.text);
  assert.deepEqual([both.modelCalls.length, both.requests.map(({ actionId }) => actionId)], [1, ['orders.list']]);
  // One that calls what it was not offered gets nothing for it.
  const stubborn = world(closed);
  assert.notEqual((await stubborn.tell(SAYS)).response.status, 'refused');
  assert.deepEqual([stubborn.requests.some(({ actionId }) => actionId === 'orders.cancel'), refusedFor(stubborn, 'model')], [false, 0]);
});

test('a pass that is gone in the middle of a conversation takes effect at once, on every way a yes can take', async () => {
  // The gateway asks; the runtime asks; a value is asked for first.
  for (const [say, call, answers] of [[SAYS, CANCEL, 0], ['about my parcel, leave it at the door', NOTE, 0], ['about my parcel please', ['orders.note', {}], 1]] as const) {
    const proposals = gate();
    const h = world(proposals, { model: calling(call) });
    let last = await h.tell(say);
    if (answers > 0) {
      assert.equal(last.response.status, 'needs_input');
      last = await h.tell('put it behind the fence');
    }
    assert.equal(last.response.status, 'needs_confirmation', say);
    proposals.open = false;
    const { response } = await h.tell(pressOn(last.response, 'confirm'));
    assert.equal(response.status, 'refused', say);
    assert.equal(h.executed.size, 0, say);
    assert.equal(h.confirmations.length, 0, say);
    assert.equal(refusedFor(h, 'model'), 1, say);
    // The question is closed: a pass that comes back later does not bring it back.
    proposals.open = true;
    await h.tell('yes');
    assert.equal(h.executed.size, 0, say);
  }
});

test('what a customer asked for by itself, and rules placed, needs no pass', async () => {
  const closed = gate();
  closed.open = false;
  const h = world(closed);
  const asked = await h.tell('cancel my order ab-1001');
  assert.equal(asked.response.status, 'needs_confirmation');
  await h.tell('yes');
  assert.equal(h.executed.get('orders.cancel'), 1);
});

test('the ceiling, consent and safe mode hold for a proposed change as for any other', async () => {
  const low = world(gate(), { tenant: { autonomyCeiling: 'L2' } });
  await low.tell(SAYS);
  assert.equal(low.requests.some(({ actionId }) => actionId === 'orders.cancel'), false);
  assert.equal(low.modelCalls[0]?.tools?.some(({ name }) => name === 'orders.cancel'), false);
  const silent = world(gate(), { runtime: { requiredConsent: ['service'] } });
  assert.equal((await silent.tell(SAYS)).response.status, 'refused');
  assert.deepEqual([refusedFor(silent, 'consent'), silent.requests.length], [1, 0]);
  let mode: 'normal' | 'safe' = 'normal';
  const h = world(gate(), { runtime: { platformMode: () => mode } });
  const asked = await h.tell(SAYS);
  mode = 'safe';
  await h.tell(pressOn(asked.response, 'confirm'));
  assert.equal(h.executed.size, 0);
});

test('a model proposes one change at a time, and none for a message that is no request', async () => {
  const h = world(gate(), { model: calling(CANCEL, NOTE, CANCEL) });
  assert.equal((await h.tell(SAYS)).response.status, 'needs_confirmation');
  assert.equal(audits(h, 'runtime.plan.rejected').filter(({ data }) => data?.['reason'] === 'one_change').length, 2);
  assert.equal(h.requests.length, 1);
  const asking = world(gate());
  const { response } = await asking.tell('why did my parcel not come?');
  assert.notEqual(response.status, 'needs_confirmation');
  assert.equal(asking.requests.some(({ actionId }) => actionId === 'orders.cancel'), false);
});

test('a value the message does not hold is not taken from a model: the customer is asked for it', async () => {
  for (const order of ['ab-1002', 'ab-10', 'ab']) {
    const h = world(gate(), { model: calling(['orders.cancel', { order }]) });
    const { response } = await h.tell('get rid of that parcel, will you');
    assert.equal(response.status, 'needs_input', order);
  }
  const h = world(gate(), { model: calling(['orders.note', { note: 'send it to another address' }]) });
  assert.equal((await h.tell('about my parcel please')).response.status, 'needs_input');
});

const GIFTS = { agents: [{ id: 'orders', displayName: { en: 'Orders' }, description: 'Orders.', ceiling: 'L3', routing: { patterns: ['parcel', 'طرد'], weight: 2 }, subAgents: [{ id: 'gifts', displayName: { en: 'Gifts' }, routing: { patterns: ['zzz'], weight: 2 }, actions: ['orders.gift', 'orders.cancel', 'orders.note'] }] }] };

test('a choice, a yes, a day or a moment that the message does not say is a model\'s own, and is not shown as the customer\'s', async () => {
  const kept = async (say: string, call: readonly [string, JsonObject]) => {
    const h = world(gate(), { model: calling(call), sections: GIFTS as never });
    const { response } = await h.tell(say);
    return { status: response.status, args: h.requests.at(-1)?.args, text: response.text };
  };
  const cancel = (reason: string) => ['orders.cancel', { order: 'ab-1001', reason }] as const;
  assert.deepEqual((await kept('my parcel ab-1001, get rid of it', cancel('late'))).args, { order: 'ab-1001' });
  assert.deepEqual((await kept('my parcel ab-1001 is late, get rid of it', cancel('late'))).args, { order: 'ab-1001', reason: 'late' });
  assert.deepEqual((await kept('my parcel ab-1001 is late, get rid of it', cancel('mistake'))).args, { order: 'ab-1001' }, 'another one than was said');
  // A yes is only ever the answer to a question.
  const gift = await kept('my parcel ab-1001, wrap it', ['orders.gift', { order: 'ab-1001', wrap: true, when: '2027-03-01T10:00:00+04:00' }]);
  assert.equal(gift.status, 'needs_input');
  assert.doesNotMatch(gift.text, /2027/);
});

test('what a message says of a choice, a figure, a day or a moment is read from the message, in both languages', () => {
  // Sunday, 27 December 2026 in Dubai.
  const when = { now: Date.parse('2026-12-27T10:00:00.000Z'), zone: 'Asia/Dubai' };
  const action = { slots: [['kind', 'enum', { values: ['express', 'sea_view'] }], ['urgent', 'boolean'], ['day', 'date'], ['at', 'datetime'], ['sum', 'amount'], ['guests', 'integer']].map(([name, type, more]) => ({ name, type, required: false, description: '', ...(more as object) })) } as unknown as ActionDef;
  const told = (text: string, given: JsonObject) => saidValues(action, given, text, when);
  // What the review found: all three were kept.
  assert.deepEqual(told('please move 500 for me', { kind: 'express', urgent: true, day: '2027-03-01', at: '2027-03-01T10:00:00+04:00', sum: '500' }), { sum: '500' });
  assert.deepEqual(told('an express one, or one with a sea view', { kind: 'express' }), {}, 'two are named');
  assert.deepEqual(told('one with a sea view, please', { kind: 'sea_view' }), { kind: 'sea_view' });
  for (const [text, day] of [['put it off until tomorrow, will you', '2026-12-28'], ['أجّلها إلى بعد غد من فضلك', '2026-12-29'], ['أريدها غداً، شكرا', '2026-12-28'], ['on 1 March 2027 I come back', '2027-03-01']] as const) {
    assert.deepEqual(told(text, { day }), { day }, text);
    assert.deepEqual(told(text, { day: '2027-04-04' }), {}, text);
  }
  for (const text of ['tomorrow or on 1 March 2027', 'today, or tomorrow', 'in a week', 'next Monday', '03/04/2027']) assert.deepEqual([told(text, { day: '2026-12-28' }), told(text, { day: '2027-03-01' }), told(text, { day: '2027-01-03' })], [{}, {}, {}], text);
  const at = '2026-12-28T19:30:00+04:00';
  for (const text of ['a table for two tomorrow at 7:30 pm would be nice', 'طاولة غدا الساعة 7:30 مساء لو سمحت']) {
    assert.deepEqual(told(text, { at }), { at }, text);
    assert.deepEqual(told(text, { at: '2026-12-28T20:30:00+04:00' }), {}, text);
  }
  for (const text of ['a table tomorrow evening', 'at 7:30 pm', 'tomorrow at 7:30 pm London time', 'tomorrow between 6 pm and 7:30 pm']) assert.deepEqual(told(text, { at }), {}, text);
  // A figure with another currency or magnitude beside it is another figure.
  for (const text of ['send 500 USD', 'send 500k', 'send 1500', 'send -500', 'send 500 thousand']) assert.deepEqual(told(text, { sum: '500' }), {}, text);
  assert.deepEqual(told('we are 4.', { guests: 4 }), { guests: 4 });
});

test('a figure of a model stands with the currency of the action beside it, and with no other', () => {
  const action = { slots: [{ name: 'sum', type: 'amount', required: true, description: '' }] } as unknown as ActionDef;
  const own = ownMoney({ code: 'AED', words: ['dirhams', 'درهم'], others: ['درهم مغربي'] });
  const told = (text: string, sum: string | number) => saidValues(action, { sum }, text, { now: 0 }, own)['sum'];
  for (const text of ['transfer 500 AED to Ali', 'transfer AED 500 to Ali', 'transfer 500 dirhams to Ali', 'حوّل ٥٠٠ درهم إلى علي']) for (const sum of ['500', 500, '500 AED']) assert.equal(told(text, sum), '500', text);
  assert.equal(told('transfer 1,500.50 AED to Ali', '1500.50'), '1500.5');
  for (const text of ['transfer 500 USD to Ali', 'transfer $500 to Ali', 'حوّل ٥٠٠ دولار إلى علي', 'حوّل ٥٠٠ درهم مغربي إلى علي', 'transfer 1,500 AED to Ali', 'transfer 5 500 AED to Ali', 'transfer 500k AED to Ali', 'transfer money to Ali']) assert.equal(told(text, '500'), undefined, text);
  assert.equal(told('transfer 500 USD to Ali', '500 USD'), undefined);
});

test('several requests in one message: a message is taken apart only where rules place every piece, so a model proposes one change for all of it', async () => {
  const h = world(gate(), { model: calling(NOTE, CANCEL) });
  const asked = await h.tell('about my parcel, leave it at the door. something about my parcel ab-1001, get rid of it');
  assert.equal(asked.response.status, 'needs_confirmation');
  assert.deepEqual([h.modelCalls.length, h.requests.length, audits(h, 'runtime.plan.rejected').length], [1, 0, 1]);
  const { response } = await h.tell('yes');
  assert.notEqual(response.status, 'needs_confirmation', 'nothing waits behind it');
  assert.deepEqual([h.executed.get('orders.note'), h.executed.get('orders.cancel')], [1, undefined]);
});

test('a correction of a change that was shown is a new message: the model needs its pass for it again', async () => {
  const proposals = gate();
  const h = world(proposals, { model: (request) => calling(['orders.note', { note: String(request.messages.at(-1)?.content).includes('gate') ? 'leave it at the gate' : 'leave it at the door' }])(request) });
  await h.tell('about my parcel, leave it at the door');
  const corrected = await h.tell('about my parcel, better leave it at the gate');
  assert.equal(corrected.response.status, 'needs_confirmation');
  assert.match(corrected.response.text, /leave it at the gate/);
  proposals.open = false;
  await h.tell('about my parcel, leave it at the door after all');
  await h.tell('yes');
  assert.equal(h.executed.get('orders.note'), undefined);
});

/** What is stored, as the version before wrote it: without who chose the action. */
function asBefore(h: ReturnType<typeof harness>): void {
  const kv = h.storage.kv as { get: (...args: any[]) => Promise<any> };
  const get = kv.get.bind(kv);
  kv.get = async (...args) => JSON.parse(JSON.stringify((await get(...args)) ?? null, (name, value) => (name === 'chosenBy' ? undefined : value))) ?? undefined;
}

test('a question that was kept without who chose it is not carried out: refused in words and on record, and closed, whatever it asked for', async () => {
  const cases: readonly (readonly [string, string, string])[] = [
    // The gateway's confirmation, a change that was shown, one shown without its values, and a value that was asked for.
    ['confirmation', SAYS, 'yes'], ['proposal', 'order note: leave it at the door', 'yes'], ['proposal without values', 'the parcel was late, cancel my order ab-1001', 'yes'], ['slot', 'cancel my order', 'ab-1001'], ['slot of a change that is shown first', 'add an order note', 'leave it at the door'],
  ];
  const changed = (h: ReturnType<typeof harness>) => (h.executed.get('orders.cancel') ?? 0) + (h.executed.get('orders.note') ?? 0);
  for (const [kind, said, reply] of cases) {
    const h = world(gate());
    let asked = (await h.tell(said)).response.status;
    assert.equal(asked, kind.startsWith('slot') ? 'needs_input' : 'needs_confirmation', kind);
    asBefore(h);
    const { response } = await h.tell(reply);
    assert.deepEqual([response.status, refusedFor(h, 'model'), changed(h)], ['refused', 1, 0], `${kind}: ${response.text}`);
    assert.match(response.text, /not available here/, kind);
    asked = (await h.tell(reply)).response.status;
    assert.notEqual(asked, 'refused', `${kind}: the question is closed`);
    assert.equal(changed(h), 0, kind);
  }
});

test('a read that waited for a value goes on without who chose it: it changes nothing', async () => {
  const h = world(gate());
  assert.equal((await h.tell('where is my order')).response.status, 'needs_input');
  asBefore(h);
  assert.equal((await h.tell('ab-1001')).response.status, 'answered');
});
