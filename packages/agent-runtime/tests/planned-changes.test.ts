/** Planned actions (L3): a model may propose a change only while it has a pass, and what it proposes is then a change like any other. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, ModelRequest, ProposalGatePort } from '@ameen/kernel';
import { audits, harness, pressOn, type HarnessOptions } from './harness.js';

/** A gate a test can close, and what it was asked. */
function gate(): ProposalGatePort & { open: boolean; readonly asked: string[] } {
  const self = {
    open: true, asked: [] as string[],
    offers: async () => self.open,
    passOf: async (_tenant: unknown, modelRef: string, { id }: { readonly id: string }) => (self.asked.push(`${modelRef} ${id}`), self.open && modelRef === 'fake' ? 'pass-1' : undefined),
    holds: async (_tenant: unknown, pass: string) => self.open && pass === 'pass-1',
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

test('without a pass no change is offered, and one that is proposed all the same is refused, told and on record', async () => {
  const closed = gate();
  closed.open = false;
  const failing: ProposalGatePort = { offers: async () => { throw new Error('away'); }, passOf: async () => { throw new Error('away'); }, holds: async () => { throw new Error('away'); } };
  /** The offer was open and the model that then answered is another one. */
  const otherModel: ProposalGatePort = { ...gate(), passOf: async () => undefined };
  for (const [name, proposals, offered] of [['closed', closed, false], ['failing', failing, false], ['another model answered', otherModel, true]] as const) {
    const h = world(proposals);
    const { response } = await h.tell(SAYS);
    assert.equal(response.status, 'refused', name);
    assert.match(response.text, /not available here: Cancel an order/, name);
    assert.equal(h.requests.length, 0, name);
    assert.equal(refusedFor(h, 'model'), 1, name);
    assert.equal(audits(h, 'runtime.changes.withheld').length, offered ? 0 : 1, name);
    assert.equal(h.modelCalls[0]?.tools?.some(({ name: tool }) => tool === 'orders.cancel'), offered, name);
  }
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
