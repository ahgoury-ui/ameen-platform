/** What a model may say of a request that rules leave open: which read answers it, or which change is asked for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, sessionName, type JsonObject, type JsonValue, type ModelRequest } from '@ameen/kernel';
import { asksWhat, cueOf, forbids, mayAskForChange, negatedStretches } from '../src/cues.js';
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

test('a change that may be made at a low level is asked about when a model names it there, as when rules place it, and runs only after the yes', async () => {
  const sections = withAction('orders', 'changes', 'orders.pause');
  for (const ceiling of ['L1', 'L2', 'L3'] as const) for (const say of [PLANNED, ROUTED]) {
    const h = world('orders.pause', { sections, tenant: { autonomyCeiling: ceiling } });
    let last = await h.tell(say);
    assert.deepEqual([last.response.status, last.trace?.routes[0]?.action, h.requests.length], ['needs_confirmation', 'orders.pause', 0], `${ceiling} ${say}`);
    last = await h.tell(pressOn(last.response, 'confirm'));
    if (last.response.status === 'needs_input') last = await h.tell('ab-1001');
    assert.deepEqual([last.response.status, h.requests.length], ['needs_confirmation', 0], `${ceiling} ${say}: shown with its value, and not yet sent`);
    await h.tell(pressOn(last.response, 'confirm'));
    assert.deepEqual([h.executed.get('orders.pause'), h.requests[0]?.strategyLevel === 'L3'], [1, false], `${ceiling} ${say}`);
  }
});

test('that a model named the change is on record, with nothing the customer wrote', async () => {
  for (const [say, strategy] of [[PLANNED, 'planned'], [ROUTED, 'routed']] as const) for (const ceiling of ['L2', 'L3'] as const) {
    const h = world('orders.cancel', { tenant: { autonomyCeiling: ceiling } });
    const { response } = await h.tell(say);
    if (ceiling === 'L3') await h.tell(pressOn(response, 'confirm'));
    const found = audits(h, 'runtime.change.named');
    assert.deepEqual(found.map(({ subject, data }) => [subject, { ...data, requestId: typeof data?.['requestId'] }]), [['action:orders.cancel', { requestId: 'string', sessionId: sessionName(cryptoRegistry, 'demo-shop', 's-1'), agent: 'orders', subAgent: 'changes', strategy, decidedBy: 'model' }]], `${ceiling} ${say}`);
  }
  const ruled = world('orders.cancel');
  await ruled.tell('cancel my order ab-1001');
  assert.equal(audits(ruled, 'runtime.change.named').length, 0, 'rules placed this one');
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

/** The act that is forbidden stands behind another verb, or is said in another form. */
const STILL_NO = [
  'do not proceed to cancel my order', 'you do not need to cancel my order', "you don't have to cancel the order", 'please do not go ahead and cancel my order', 'do not try to cancel my order',
  // Joined letters and marks change nothing about a no.
  'ولا تلغي طلبي', 'لا تلغِّي طلبي', 'فلا ترسلوا شيئا',
  'do not get my order cancelled', 'do not have my parcel sent', 'do not stop my order', 'never proceed to cancel my order', 'do not start cancelling my order', "don't ever cancel my order",
];

test('a message that only says not to do something is placed nowhere, and no model is asked what else it might mean', async () => {
  for (const say of ['do not cancel my order', "don't touch my parcel", 'please do not send anything', 'لا تلغي طلبي', 'من فضلك لا ترسلوا شيئا', ...STILL_NO]) for (const says of ['orders.list', 'orders.cancel']) {
    const h = world(says);
    const { response, trace } = await h.tell(say);
    assert.deepEqual([h.modelCalls.length, h.requests.length, trace?.routes[0]?.action], [0, 0, undefined], say);
    assert.notEqual(response.status, 'needs_confirmation', say);
  }
});

test('a request that only begins like a refusal is never met with silence: it goes to a rule that placed it, or to a model', async () => {
  // A rule placed it: the customer is asked about that, and no model is needed.
  for (const say of ["don't forget to cancel my order", 'do not hesitate to cancel my order now', 'never mind cancel my order', 'never got my parcel cancel the order', "please don't wait cancel my order", 'never received my parcel cancel the order', "don't stop helping me cancel my order"]) {
    const h = world('none');
    const { response, trace } = await h.tell(say);
    assert.deepEqual([response.status, trace?.routes[0]?.action, h.modelCalls.length, h.requests.length], ['needs_confirmation', 'orders.cancel', 0, 0], say);
  }
  // Nothing placed it, or what it says not to do is not what it asks for: a model may name the change.
  for (const say of ["please don't let anyone use my parcel", 'do not leave that thing with the neighbour', 'لا توقفوا عن مساعدتي ألغوا الطلب', 'لا تنسوا الذي اشتريته', "don't let them cancel my order"]) {
    const h = world('orders.cancel');
    const { response } = await h.tell(say);
    assert.ok(h.modelCalls.length > 0, say);
    assert.deepEqual([response.status, h.executed.size], ['needs_confirmation', 0], say);
    // Without a model it is no silence either, and nothing that was not asked for is shown.
    const alone = harness();
    assert.equal((await alone.tell(say)).trace?.routes.some(({ outcome }) => outcome === 'answered'), false, say);
    assert.equal(alone.requests.length, 0, say);
  }
});

test('what forbids, and what may ask for a change, in both languages', () => {
  for (const text of ['do not freeze it', "don't block my card", 'never call me again', 'لا توقف بطاقتي', 'لو سمحت لا تلغوا الحجز']) assert.deepEqual([forbids(text), mayAskForChange(text)], [true, false], text);
  for (const text of [...STILL_NO, 'do not stop my card', 'do not get my card frozen', 'you do not need to cancel my order']) assert.deepEqual([forbids(text), mayAskForChange(text)], [true, false], text);
  for (const text of ["don't stop helping me block my card", 'do not stop to ask block it', 'never stopped working before cancel it', 'never received it cancel the order', "don't get worried block it"]) assert.equal(forbids(text), false, text);
  // Something that does not work, somebody who lacks something, and a request beside the no.
  for (const text of ["I don't have access any more", "don't have my card any more", 'do not wait, cancel it', 'لا تعمل بطاقتي', 'لا أستطيع الدخول', 'ما أقدر أدخل حسابي', 'ما وصلني شيء', 'ضاعت محفظتي أمس', 'my wallet was taken yesterday', 'ابغى الغيه']) assert.equal(forbids(text), false, text);
  for (const text of ['do not let the thief use my card', "please don't let anyone use it", "don't forget to cancel it", 'do not hesitate to block it now', 'never mind block it', 'never got my parcel cancel the order', "don't close it cancel the order", 'لا توقفوا عن مساعدتي أوقفوا البطاقة', 'لا تنسوا إلغاء الطلب', 'لا تترددوا في إيقافها', 'لا ترسلوها ألغوا الطلب']) assert.equal(forbids(text), false, text);
  for (const text of ['لا تعمل بطاقتي', 'لا أستطيع الدخول', 'ما أقدر أدخل حسابي', 'ما وصلني شيء', 'ضاعت محفظتي أمس', 'my wallet was taken yesterday', 'ابغى الغيه']) assert.equal(mayAskForChange(text), true, text);
  for (const text of ['ما هي الرسوم', 'ما رسوم التحويل', 'متى تفتحون', 'why was it cancelled', 'show my orders', 'لا أريد بطاقة', "I don't want a card"]) assert.equal(mayAskForChange(text), false, text);
  for (const text of ['ولا توقف بطاقتي', 'لا توقّف بطاقتي', 'لا تُوقِف بطاقتي']) assert.equal(forbids(text), true, text);
  // The article is no request to cancel, and neither is what was done before. A request beside the no is one.
  for (const text of ['لا تلغوا حجز الغرفة', 'لا تلغوا موعد الغد', 'لا تلغي طلب الغداء', 'لا تلغي الطلب الذي أرسلته', 'لا تلغوا ما حجزت، الغرفة'.replace('،', ' ')]) assert.deepEqual([forbids(text), mayAskForChange(text)], [true, false], text);
  for (const text of ['لا ترسلوها ألغوا الطلب', 'لا ترسلها ألغ الطلب', 'لا ترسلها ألغي الطلب', 'لا ترسله وألغوه', 'لا ترسلوا الطلب ألغِه', 'لا تغيروه احجزوا لي غيره', 'لا تفتحوها أغلقها']) assert.equal(forbids(text), false, text);
  // The place of a no is its place in what the customer wrote.
  for (const text of ['لا تُوقِفْ بطاقتي', 'please, لا توقف بطاقتي']) assert.deepEqual(negatedStretches(text).map(({ from, to }) => text.slice(from, to))[0], text.slice(text.indexOf('ت')), text);
  // "ما" is "what" and "not".
  for (const [text, asks] of [['ما أطول مدة لتمويل المنزل', true], ['ما تكلفة التوصيل', true], ['ما أقدر أدخل حسابي', false], ['ما تخلوا أحد يستخدم بطاقتي', false], ['ما تنسوا إلغاء الطلب', false]] as const) assert.equal(asksWhat(text), asks, text);
});
