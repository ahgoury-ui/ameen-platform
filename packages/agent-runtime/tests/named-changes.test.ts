/** What a model may say of a request that rules leave open: which read answers it, or which change is asked for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue, ModelRequest } from '@ameen/kernel';
import { cueOf, forbids, mayAskForChange } from '../src/cues.js';
import { SECTIONS, audits, harness, pressOn, type HarnessOptions } from './harness.js';

type Agents = readonly { readonly id: string; readonly subAgents: readonly { readonly id: string; readonly actions: readonly string[] }[] }[];
/** The stand-in pack with one more action in a sub-agent. */
const withAction = (agent: string, subAgent: string, action: string): Readonly<Record<string, JsonValue>> => ({
  agents: (SECTIONS['agents'] as unknown as Agents).map((one) => (one.id !== agent ? one : { ...one, subAgents: one.subAgents.map((sub) => (sub.id === subAgent ? { ...sub, actions: [...sub.actions, action] } : sub)) })) as unknown as JsonValue,
});
const choices = (request: ModelRequest | undefined): readonly string[] => ((request?.output?.schema as { properties?: { choice?: { enum?: readonly string[] } } } | undefined)?.properties?.choice?.enum ?? []);
const each = (names: readonly string[]): readonly string[] => [...new Set(names)];

test('an action that two sub-agents share is given to a model once, as a tool and as a name, and is one of the choices once', async () => {
  const sections = withAction('orders', 'changes', 'orders.list');
  const planned = harness({ sections, model: () => ({}) });
  await planned.tell('something about my parcel ab-1001');
  const tools = planned.modelCalls[0]?.tools?.map(({ name }) => name) ?? [];
  assert.ok(tools.includes('orders.list'));
  assert.deepEqual(tools, each(tools));
  const named = harness({ sections, model: (request) => ({ structured: { choice: choices(request).includes('orders') ? 'orders' : 'none' } }) });
  const { response } = await named.tell('that thing I bought');
  const offered = choices(named.modelCalls.at(-1));
  assert.ok(offered.includes('orders.list'));
  assert.deepEqual(offered, each(offered));
  const shown = response.ui.flatMap(({ actions = [] }) => actions.map(({ id, label }) => `${id} ${label}`));
  assert.deepEqual(shown, each(shown));
});

/** A model that places a request at the agent of orders, and then says what `says` says of it: a tool with values, or a name. */
const model = (says: string, values: JsonObject = {}) => (request: ModelRequest) => {
  if (request.task === 'plan') return says === 'none' ? {} : { toolCalls: [{ id: 'c', name: says, arguments: values }] };
  const from = choices(request);
  return { structured: { choice: from.includes('orders') ? 'orders' : from.includes(says) ? says : 'none' } };
};
const world = (says: string, more: HarnessOptions = {}, values: JsonObject = {}) => harness({ model: model(says, values), ...more });
/** Placed at the agent by a pattern, so that the model plans; and placed nowhere, so that it classifies. */
const PLANNED = 'my parcel ab-1001, get rid of it';
const ROUTED = 'ما عدت أريد الذي اشتريته';

test('a change a model names is asked about without a value of the model, and is the customer\'s own choice from the yes on', async () => {
  for (const say of [PLANNED, ROUTED]) {
    const h = world('orders.cancel', {}, { order: 'ab-9999', reason: 'mistake' });
    const asked = await h.tell(say);
    assert.deepEqual([asked.response.status, asked.trace?.routes[0]?.action, asked.trace?.routes[0]?.decidedBy], ['needs_confirmation', 'orders.cancel', 'model'], say);
    assert.match(asked.response.text, /Cancel an order/);
    assert.deepEqual([h.requests.length, JSON.stringify(asked.response).includes('ab-9999')], [0, false], say);
    // What the customer wrote is read by the engine; what is missing is asked for; and the change is shown once more with it.
    let next = await h.tell(pressOn(asked.response, 'confirm'));
    if (say === ROUTED) {
      assert.deepEqual([next.response.status, next.trace?.routes[0]?.askedSlot], ['needs_input', 'order']);
      next = await h.tell('ab-1001');
    }
    assert.equal(next.response.status, 'needs_confirmation', say);
    assert.equal(h.executed.get('orders.cancel'), undefined, say);
    assert.deepEqual(h.requests.at(-1)?.args, { order: 'ab-1001' }, say);
    await h.tell(pressOn(next.response, 'confirm'));
    assert.equal(h.executed.get('orders.cancel'), 1, say);
  }
});

test('a no to a named change leaves nothing behind, and a yes from anybody else is none', async () => {
  const h = world('orders.cancel');
  await h.tell(PLANNED);
  const other = await h.tell('yes', { actor: { kind: 'staff', id: 'staff-1' } });
  assert.equal(other.response.status, 'refused');
  await h.tell('no');
  await h.tell('yes');
  assert.deepEqual([h.requests.length, h.executed.size], [0, 0]);
});

test('where the change may not be made here that is said, with a person who can help, and nothing is shown in its place', async () => {
  for (const ceiling of ['L1', 'L2'] as const) for (const say of [PLANNED, ROUTED]) {
    const h = world('orders.cancel', { tenant: { autonomyCeiling: ceiling } });
    const { response } = await h.tell(say, { locale: say === ROUTED ? 'ar' : 'en' });
    assert.equal(response.status, 'refused', `${ceiling} ${say}`);
    assert.match(response.text, say === ROUTED ? /يمكن لأحد الموظفين مساعدتك/ : /A member of staff can help you with it/);
    assert.deepEqual([h.requests.length, audits(h, 'runtime.action.refused').length], [0, 1]);
  }
});

test('when a model finds nothing that fits a request, the customer is asked and not shown the first thing on the list', async () => {
  for (const say of [PLANNED, ROUTED]) {
    const h = world('none');
    const { response } = await h.tell(say);
    assert.deepEqual([response.status, h.requests.length], ['needs_input', 0], say);
    assert.ok(response.ui.some(({ actions = [] }) => actions.some(({ label }) => label === 'Cancel an order')), say);
  }
});

test('a model is not asked for the name of a change where a message asks something, wants to be shown something, or says not to', async () => {
  for (const say of ['وريني اللي اشتريته', 'what about that thing I bought', 'show me that thing I bought', "I don't want a new one of those"]) {
    const h = world('orders.cancel');
    await h.tell(say);
    const names = h.modelCalls.flatMap((call) => [...choices(call), ...(call.tools ?? []).map(({ name }) => name)]);
    if (cueOf(say) !== undefined) assert.ok(!names.includes('orders.cancel'), `${say}: ${names.join(', ')}`);
    assert.equal(h.executed.size === 0 || !h.executed.has('orders.cancel'), true);
  }
});

test('a message that only says not to do something is placed nowhere, and no model is asked what else it might mean', async () => {
  for (const say of ['do not cancel my order', "don't touch my parcel", 'please do not send anything', 'لا تلغي طلبي', 'من فضلك لا ترسلوا شيئا']) {
    const h = world('orders.list');
    const { trace } = await h.tell(say);
    assert.deepEqual([h.modelCalls.length, h.requests.length, trace?.routes[0]?.action], [0, 0, undefined], say);
  }
});

test('what forbids, and what may ask for a change, in both languages', () => {
  for (const text of ['do not freeze it', "don't block my card", 'never call me again', 'لا توقف بطاقتي', 'لو سمحت لا تلغوا الحجز']) assert.deepEqual([forbids(text), mayAskForChange(text)], [true, false], text);
  // Something that does not work, somebody who lacks something, and a request beside the no.
  for (const text of ["I don't have access any more", "don't have my card any more", 'do not wait, cancel it', 'لا تعمل بطاقتي', 'لا أستطيع الدخول', 'ما أقدر أدخل حسابي', 'ما وصلني شيء', 'ضاعت محفظتي أمس', 'my wallet was taken yesterday', 'ابغى الغيه']) assert.equal(forbids(text), false, text);
  for (const text of ['لا تعمل بطاقتي', 'لا أستطيع الدخول', 'ما أقدر أدخل حسابي', 'ما وصلني شيء', 'ضاعت محفظتي أمس', 'my wallet was taken yesterday', 'ابغى الغيه']) assert.equal(mayAskForChange(text), true, text);
  for (const text of ['ما هي الرسوم', 'ما رسوم التحويل', 'متى تفتحون', 'why was it cancelled', 'show my orders', 'لا أريد بطاقة', "I don't want a card"]) assert.equal(mayAskForChange(text), false, text);
});
