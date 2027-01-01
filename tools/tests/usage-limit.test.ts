/** Everything a plan includes is used up, on a running server: what customers are told, what can still be finished, and what no plan ever touches. Decision 0127. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { QUEUES } from './admin-helpers.js';
import { key } from './server-helpers.js';
import { SHOP, checked, early, givePlan, monthOf, planWith, toNextMonth, tokenOf, passes } from './usage-kit.js';
import { soundOf, turnOn, voiceTalker } from './voice-kit.js';
import { said, type Lines } from './whatsapp-kit.js';

const USED_UP = /cannot take new requests at the moment.*already can still be finished.*member of staff.*I want to talk to a person/;
/** From now on nothing new: less is included than was used already. */
const nothingMore = async (world: Lines, measures: JsonObject = { turns: { included: 0, above: 'stop' } }): Promise<void> => {
  await givePlan(world, planWith('sandbar', { fee: '0', measures }), monthOf(world.now()));
  // A server looks at the plan every ten seconds.
  await world.later(11_000);
};

test('a new request is turned away in words on every channel, a question that waits for a yes is answered, and it is free', async (t) => {
  const world = await early(t);
  const token = tokenOf(world);
  const session = await world.session(SHOP, token);
  const say = async (text: string, more: object = {}): Promise<any> => (await world.say(SHOP, session, text, { token, ...more })).json;
  assert.equal((await say('cancel order DS-20417')).status, 'needs_confirmation');
  const phone = world.simulator.phone('971500000001', 'AE.first');
  await nothingMore(world);
  const before = (await world.ok(SHOP, 'demo-business', '/plan')).figures;

  const own = key();
  const no = await say('where is my order DS-20417', { key: own });
  assert.deepEqual([no.status, USED_UP.test(no.text), no.error.code], ['refused', true, 'budget_exhausted']);
  assert.equal((await say('where is my order DS-20417', { key: own })).turnId, no.turnId, 'the same message is the same answer');
  assert.match(said(await world.write(phone, 'where is my order DS-20417')), USED_UP);
  const arabic = (await world.call(SHOP, '/v1/chat', { body: { sessionId: await world.session(SHOP), idempotencyKey: key(), locale: 'ar', input: { kind: 'text', text: 'مرحبا' } } })).json;
  assert.match(arabic.text, /لا يمكن للمساعد استقبال طلبات جديدة/);
  assert.equal((await world.ledger(SHOP, 'runtime.limit.refused')).length, 3);

  const { figures, measures } = await world.ok(SHOP, 'demo-business', '/plan');
  assert.deepEqual(figures, before, 'what is turned away is free');
  assert.deepEqual(measures.map(({ measure, standing, then }: any) => [measure, standing, then]), [['turns', 'reached', 'stop']]);
  assert.equal((await say('yes')).status, 'answered');
  assert.equal((await world.outcomes(SHOP, 'orders.cancel_order')).at(-1), 'executed', 'the order is cancelled, although nothing new is begun');
  assert.equal((await world.ledger(SHOP, 'metering.limit.reached')).length, 1);

  await passes(world, toNextMonth(world.now()));
  const [next, fresh] = [tokenOf(world), await world.session(SHOP, tokenOf(world))];
  assert.match((await world.say(SHOP, fresh, 'where is my order DS-20417', { token: next })).json.text, USED_UP, 'a plan with nothing in it');
  await givePlan(world, planWith('sandbar', { fee: '0', measures: { turns: { included: 1, above: 'stop' } } }), monthOf(world.now()));
  assert.equal((await world.say(SHOP, fresh, 'where is my order DS-20417', { token: next })).json.status, 'answered');
});

test('with a plan that includes nothing a person can be asked for on every channel, and what is stolen goes to one; the rest of the message is not answered', async (t) => {
  const world = await early(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  await nothingMore(world, { turns: { included: 0, above: 'stop' }, conversations: { included: 0, above: 'stop' } });
  const before = (await world.ok(SHOP, 'demo-business', '/plan')).figures;
  const token = tokenOf(world);
  const written = async (text: string, who = token): Promise<any> => (await world.say(SHOP, await world.session(SHOP, who), text, { token: who })).json;
  const person = await written('where is my order DS-20417 and I want to talk to a person');
  assert.equal(person.status, 'handed_off', person.text);
  assert.doesNotMatch(person.text, /DS-20417/);
  assert.equal((await written('my parcel was stolen', tokenOf(world, 'cust-2'))).status, 'handed_off');
  assert.match(said(await world.write(world.simulator.phone('971500000009', 'AE.ninth'), 'أريد التحدث إلى موظف')), /خدمة العملاء|قائمة|الانتظار/);
  assert.match((await written('when are you open', tokenOf(world, 'cust-3'))).text, USED_UP);
  const { figures } = await world.ok(SHOP, 'demo-business', '/plan');
  assert.deepEqual([figures.turns - before.turns, (await world.ledger(SHOP, 'runtime.limit.passed')).length], [3, 3], 'and they are counted');
  assert.equal((await world.outcomes(SHOP, 'orders.get_order')).length, 0, 'nothing was looked up');
  assert.equal((await world.ok(SHOP, 'demo-desk', '/cases')).items.length, 3);
});

test('a request that waits for a person is kept, both sides go on with it, and an erasure, an export and the kill switch work', async (t) => {
  const world = await early(t);
  const { ok, twoPeople } = world;
  await twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  const token = tokenOf(world);
  const session = await world.session(SHOP, token);
  const say = async (text: string): Promise<any> => (await world.say(SHOP, session, text, { token })).json;
  for (let order = 1; order <= 6; order += 1) {
    await say(`cancel order DS-1000${order}`);
    await say('yes');
  }
  const { items: [waiting] } = await ok(SHOP, 'demo-desk', '/cases');
  assert.ok(waiting);
  await nothingMore(world);
  await ok(SHOP, 'demo-desk', `/cases/${waiting.id}/take`, { body: {} });
  assert.equal((await say('are you still there?')).status, 'with_person', 'what a customer writes to a person is no new request');
  await ok(SHOP, 'demo-desk', `/cases/${waiting.id}/message`, { body: { text: 'Yes, I am here.', key: key() } });
  const { messages } = (await world.call(SHOP, '/v1/chat/messages', { body: { sessionId: session }, token })).json;
  assert.match(JSON.stringify(messages), /Yes, I am here/);

  for (const type of ['access', 'erasure']) {
    const { request } = await ok(SHOP, 'demo-privacy', '/data-requests', { body: { type, subjectId: 'cust-1', channel: 'email' } });
    assert.equal((await world.ask(SHOP, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} })).status, 200, type);
  }
  assert.equal((await ok(SHOP, 'demo-security', '/audit/verify', { body: {} })).verification.ok, true);
  await ok(SHOP, 'demo-operations', '/switches', { method: 'PUT', body: { mode: 'safe', reason: 'a try' } });
  const check = await checked(world);
  assert.equal(check.ok, true, 'and the count holds after somebody was erased');
});

test('sound is refused before it is given to anybody when its minutes are used up, and what was asked is still spoken', async (t) => {
  const world = await early(t);
  await turnOn(world);
  const talker = await voiceTalker(world);
  const sound = soundOf({ text: 'hello', certainty: 0.95 });
  const heard = async (): Promise<number> => (await world.ledger(SHOP, 'voice.sound.used')).filter(({ data }) => data['what'] === 'heard').length;
  assert.equal((await talker.post('/v1/voice/listen', { sound })).status, 200);
  assert.equal((await talker.post('/v1/voice/listen', { sound })).status, 200, 'the answer was lost on its way, and the browser sends it again');
  assert.equal(await heard(), 1, 'the same sound twice is counted once');
  assert.equal((await talker.post('/v1/voice/listen', { sound: soundOf({ text: '' }) })).json.text, '');
  assert.equal(await heard(), 1, 'silence is no use to anybody');
  const { json } = await talker.speak({ text: 'where is my order', certainty: 0.9 }, { listens: false });
  await nothingMore(world, { voiceMinutes: { included: 1, above: 'stop' } });
  const refused = await talker.post('/v1/voice/listen', { sound: soundOf({ text: 'and another thing', certainty: 0.95 }) });
  assert.deepEqual([refused.status, refused.json.error.code], [429, 'rate_limited']);
  assert.equal(await heard(), 2);
  for (let again = 0; again < 2; again += 1) assert.equal((await talker.post('/v1/voice/speak', { turnId: json.turnId, part: 0 })).status, 200);
  const spoken = (await world.ledger(SHOP, 'voice.sound.used')).filter(({ data }) => data['what'] === 'spoken');
  assert.equal(spoken.length, 1, 'hearing it once more is no other use');
  assert.deepEqual(Object.keys(spoken[0]?.data ?? {}).sort(), ['channel', 'ms', 'what'], 'and the entry names nobody');
  // Written, it goes on: a plan stops what it names and nothing else.
  assert.equal((await world.say(SHOP, talker.session, 'where is my order DS-20417')).status, 200);
  assert.equal((await world.server.modules.trust.ledger.verify(tenantScope(SHOP))).ok, true);
});
