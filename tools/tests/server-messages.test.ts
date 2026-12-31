/** Waiting for a person over the public API: who may ask for what people wrote, and what the answer says. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { key, worldOf } from './server-helpers.js';

const SHOP = tenantScope('demo-shop');
const QUEUES = { queues: [{ name: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' } }], standard: 'service', waitHours: 72, answerMinutes: 15 };

test('a customer whose request waits for a person asks for messages, leaves it, and nobody else sees any of it', async (t) => {
  const world = await worldOf(t);
  const { runtime } = world.server.modules;
  const token = world.token('demo-shop', 'cust-1');
  const session = await world.session('demo-shop', token);
  const ask = (body: object, as: string | undefined = token) => world.call('demo-shop', '/v1/chat/messages', { body, ...(as === undefined ? {} : { token: as }) });
  assert.deepEqual((await ask({ sessionId: session })).json, { state: 'none', messages: [] });
  await runtime.handoff.set(SHOP, QUEUES, { actor: { kind: 'staff', id: 'staff-a' }, changeId: 'chg_1', replaces: 0 });
  // The rules of the pack let a customer cancel five orders a day. The next one goes to a person.
  let answer = await world.say('demo-shop', session, 'hello', { token });
  for (let order = 1; order <= 6; order += 1) {
    await world.say('demo-shop', session, `cancel order DS-1000${order}`, { token });
    answer = await world.say('demo-shop', session, 'yes', { token });
  }
  assert.equal(answer.json.handoff?.state, 'waiting', answer.text);
  assert.equal(answer.json.handoff.leave.id, 'leave_case');
  const waits = await ask({ sessionId: session, locale: 'ar' });
  assert.deepEqual([waits.status, waits.json.state, waits.json.queue, waits.json.messages, waits.json.askAgainMs], [200, 'waiting', 'خدمة العملاء', [], 15_000]);
  // The session is theirs, and so is what is said in it.
  assert.equal((await ask({ sessionId: session }, world.token('demo-shop', 'cust-2'))).status, 404);
  assert.equal((await ask({ sessionId: 's_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })).status, 404);
  assert.equal((await ask({ sessionId: session, after: 'x' })).status, 400);
  const other = world.token('demo-shop', 'cust-2');
  assert.deepEqual((await ask({ sessionId: await world.session('demo-shop', other) }, other)).json, { state: 'none', messages: [] });
  await runtime.switches.set(SHOP, { mode: 'stopped', by: { kind: 'staff', id: 'staff-a' }, reason: 'a test' });
  assert.equal((await ask({ sessionId: session })).status, 503);
  await runtime.switches.set(SHOP, { mode: 'normal', by: { kind: 'staff', id: 'staff-a' }, reason: 'a test' });
  const left = await world.call('demo-shop', '/v1/chat', { body: { sessionId: session, idempotencyKey: key(), input: { kind: 'ui_action', actionId: 'leave_case' } }, token });
  assert.match(left.json.text, /no longer in the queue “Customer service”/);
  assert.deepEqual((await ask({ sessionId: session })).json, { state: 'none', messages: [] });
});
