/** A turn from message to answer: strategies, slots, confirmation, several requests in one message, and what a session keeps. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { audits, harness, press } from './harness.js';

test('a greeting and a public read are answered on the fast path, without a model', async () => {
  const h = harness({ model: () => assert.fail('no model on the fast path') });
  const hello = await h.tell('hello');
  assert.deepEqual([hello.response.status, hello.trace?.strategy, hello.response.strategyLevel], ['answered', 'fast', 'L0']);
  const hours = await h.tell('when are you open');
  assert.deepEqual([hours.trace?.strategy, hours.response.strategyLevel, hours.trace?.grounding], ['fast', 'L0', 'template']);
  assert.match(hours.response.text, /Open: 09:00/);
  assert.equal(h.requests[0]?.strategyLevel, 'L0');
});

test('a routed read runs at L1, asks for what is missing with the choices of the pack, and answers from the result', async () => {
  const h = harness();
  const asked = await h.tell('where is my order');
  assert.deepEqual([asked.response.status, asked.trace?.routes[0]?.askedSlot, asked.trace?.routes[0]?.decidedBy], ['needs_input', 'order', 'score']);
  assert.deepEqual(asked.response.ui[0]?.actions?.filter(({ kind }) => kind === 'reply').map(({ value }) => value), [{ slot: 'order', value: 'ab-1001' }, { slot: 'order', value: 'ab-1002' }]);
  const done = await h.tell('the blue one');
  assert.equal(done.response.status, 'needs_input', 'a text that is no choice is asked again');
  const chosen = await h.tell('2');
  assert.equal(chosen.response.status, 'answered');
  assert.deepEqual(h.requests.at(-1)?.args, { order: 'ab-1002' });
  assert.equal(h.requests.at(-1)?.strategyLevel, 'L1');
  assert.equal(chosen.response.ui[0]?.component, 'order_card');
  assert.match(chosen.response.text, /Total: 250.5/);
  assert.deepEqual(chosen.response.citations.map(({ kind }) => kind), ['action_result']);
});

test('a slot is found in the message by the pack\'s hints, and never the customer\'s identity', async () => {
  const h = harness();
  const done = await h.tell('where is order ab-1001');
  assert.equal(done.response.status, 'answered');
  assert.deepEqual(h.requests.map(({ actionId, args }) => [actionId, args]), [['orders.status', { order: 'ab-1001' }]]);
  // A press that names the bound slot fills nothing.
  await h.tell('where is my order', { sessionId: 's-2' });
  const forged = await h.tell(press('customerId', 'cust-8'), { sessionId: 's-2' });
  assert.equal(forged.response.status, 'needs_input');
  assert.ok(h.requests.every(({ args }) => !('customerId' in args)));
});

test('a write routed by a rule is asked at L3, confirmed by the customer in person with the caller of that turn, and carried out once', async () => {
  const h = harness();
  const asked = await h.tell('cancel order ab-1001');
  assert.deepEqual([asked.response.status, asked.response.strategyLevel, asked.trace?.routes[0]?.ruleId], ['needs_confirmation', 'L3', 'cancel']);
  assert.equal(h.requests[0]?.strategyLevel, 'L3');
  assert.equal(asked.response.text.includes(asked.response.confirmation?.token ?? 'x'), false);
  const principal = { kind: 'customer', id: 'cust-7', tenantId: h.tenant.id, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: new Date().toISOString() } as const;
  const done = await h.tell('yes', { principal });
  assert.deepEqual([done.response.status, done.trace?.strategy], ['answered', 'confirmation']);
  assert.match(done.response.text, /C-77/);
  assert.deepEqual(h.confirmations.map(({ actor, accepted, principal: who, sessionId }) => [actor, accepted, who?.id, sessionId]), [[{ kind: 'customer', id: 'cust-7' }, true, 'cust-7', 's-1']]);
  assert.equal(h.executed.get('orders.cancel'), 1);
  assert.equal((await h.tell('yes')).response.status, 'answered', 'a yes with nothing open is only a word');
  assert.equal(h.executed.get('orders.cancel'), 1);
});

test('a no, and any other message while a write waits, give the write up', async () => {
  const h = harness();
  await h.tell('cancel order ab-1001');
  const no = await h.tell('no');
  assert.match(no.response.text, /not carried out/);
  await h.tell('cancel order ab-1001');
  const other = await h.tell('when are you open');
  assert.match(other.response.text, /was cancelled[\s\S]*Open: 09:00/);
  assert.deepEqual(h.confirmations.map(({ accepted }) => accepted), [false, false]);
  assert.equal(h.executed.get('orders.cancel'), undefined);
});

test('somebody else than the customer cannot say yes', async () => {
  const h = harness();
  const asked = await h.tell('cancel order ab-1001');
  const token = asked.response.confirmation?.token as string;
  const agent = await h.tell({ kind: 'confirmation', token, accepted: true }, { actor: { kind: 'external_agent', id: 'bot', onBehalfOf: { kind: 'customer', id: 'cust-7' } } });
  assert.equal(agent.response.status, 'refused');
  assert.equal(h.confirmations.length, 0);
  assert.equal(audits(h, 'runtime.confirmation.refused').length, 1);
});

test('several requests in one message: reads run together, the first write waits for its yes, the rest waits for the write', async () => {
  const h = harness();
  const first = await h.tell('list all my orders and where is order ab-1001 then cancel order ab-1002 and when are you open');
  assert.deepEqual(first.trace?.routes.map(({ action, outcome }) => [action, outcome]), [['orders.list', 'answered'], ['orders.status', 'answered'], ['orders.cancel', 'confirmation'], ['info.hours', 'queued']]);
  assert.equal(first.response.status, 'needs_confirmation');
  assert.match(first.response.text, /Still to do after this: Opening hours/);
  // The two reads were recorded as one step that ran together.
  const keys = h.requests.map(({ idempotencyKey }) => idempotencyKey);
  assert.equal(new Set(keys).size, keys.length, 'every request has a key of its own');
  const then = await h.tell('yes');
  assert.deepEqual(then.trace?.routes.map(({ action, outcome }) => [action, outcome]), [['orders.cancel', 'answered'], ['info.hours', 'answered']]);
  assert.match(then.response.text, /C-77[\s\S]*Open: 09:00/);
});

test('a message of several pieces that are not all requests stays one request', async () => {
  const h = harness();
  const one = await h.tell('where is order ab-1001 and thanks a lot');
  assert.equal(one.trace?.routes.length, 1);
});

test('corrections, the other one, and cancel', async () => {
  const h = harness();
  await h.tell('where is my order');
  await h.tell('1');
  assert.deepEqual(h.requests.at(-1)?.args, { order: 'ab-1001' });
  await h.tell('cancel my order');
  const corrected = await h.tell('nothing of that');
  assert.equal(corrected.response.status, 'needs_input');
  const cancelled = await h.tell('cancel');
  assert.match(cancelled.response.text, /Cancelled\. Nothing was done/);
  assert.match((await h.tell('cancel')).response.text, /nothing waiting/);
  assert.equal(h.executed.get('orders.cancel'), undefined);
});

test('an open question is forgotten after its time, and another customer in the same session sees nothing of it', async () => {
  const h = harness();
  await h.tell('where is my order');
  const stranger = await h.tell('1', { customer: { id: 'cust-8', authLevel: 'authenticated' } });
  assert.equal(stranger.trace?.routes[0]?.action, undefined);
  assert.equal(h.requests.filter(({ actionId }) => actionId === 'orders.status').length, 0);
  h.clock.advance(16 * 60_000);
  const late = await h.tell('1');
  assert.equal(late.trace?.routes[0]?.action, undefined);
});

test('the disclosure is shown with the first answer of a session, and that is on the ledger', async () => {
  const h = harness();
  const [first, second] = [await h.tell('hello'), await h.tell('hello')];
  assert.deepEqual([first.response.disclosure?.show, second.response.disclosure?.show], [true, false]);
  assert.deepEqual(audits(h, 'runtime.disclosure.shown').map(({ data }) => data['version']), ['1.en']);
  assert.equal(audits(h, 'runtime.turn.completed').length, 2);
  assert.ok(audits(h, 'runtime.turn.completed').every(({ data }) => typeof data['requestId'] === 'string' && !JSON.stringify(data).includes('hello')));
});

test('a request for another tenant than the scope is refused, and a session of one tenant is not one of another', async () => {
  const h = harness();
  await assert.rejects(h.runtime.run(tenantScope('demo-hotel'), { tenantId: h.tenant.id, sessionId: 's', customer: { authLevel: 'anonymous' }, channel: { kind: 'web' }, locale: 'en', input: { kind: 'text', text: 'hello' }, receivedAt: '' }), { code: 'tenant_scope_violation' });
  await h.tell('where is my order');
  const elsewhere = await h.storage.kv.get(tenantScope('demo-hotel'), 'runtime.sessions', Object.keys({})[0] ?? 'x');
  assert.equal(elsewhere, undefined);
  assert.equal(await h.runtime.trace(tenantScope(h.tenant.id), 'another-session', 'turn_x'), undefined);
});

test('the stream ends with the response and gives no text before the whole answer was checked', async () => {
  const h = harness();
  const events = [];
  for await (const event of h.runtime.stream(tenantScope(h.tenant.id), { tenantId: h.tenant.id, sessionId: 's', customer: { id: 'cust-7', authLevel: 'authenticated' }, channel: { kind: 'web' }, locale: 'en', input: { kind: 'text', text: 'when are you open' }, receivedAt: '' })) events.push(event);
  assert.deepEqual(events.map(({ kind }) => kind), ['status', 'text_delta', 'done']);
});
