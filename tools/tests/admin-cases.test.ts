/** People who answer customers, over the admin API and the public one of a running server whose worker keeps the times. Decision 0123. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { KEEPS } from '@ameen/agent-runtime';
import { platformScope, tenantScope, withTenant, type JsonObject, type Tenant } from '@ameen/kernel';
import { demoStaff } from '../lib/demo.mjs';
import { QUEUES, adminWorld, type AdminWorld } from './admin-helpers.js';
import { RETURNS } from './admin-tenant.js';
import { key } from './server-helpers.js';

const SHOP = 'demo-shop';
const CASES = '/cases';
const HANDOFF = 'runtime.handoff.set';
const PRAISED = 'I love my red bicycle';

interface Bench {
  readonly world: AdminWorld;
  readonly at: string;
  ok(who: string, path: string, body?: JsonObject): Promise<any>;
  refused(status: number, who: string, path: string, body?: JsonObject): Promise<string>;
  say(text: string): Promise<any>;
  /** The last event of a streamed answer. */
  streamed(text: string): Promise<any>;
  fetched(after?: number): Promise<any>;
}

/** A customer whose sixth cancellation of a day waits for a person: the rules of the pack let them have five. */
async function bench(t: TestContext): Promise<Bench> {
  const world = await adminWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  await world.ok(SHOP, 'demo-business', '/knowledge/sources', { body: RETURNS });
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/sources/returns/changes', {});
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/answers/changes', { answer: 'gift-wrap', questions: ['Do you wrap gifts?'], text: 'Yes. Wrapping a gift is free.', sources: ['returns'] });
  const token = world.token(SHOP, 'cust-1');
  const session = await world.session(SHOP, token);
  const say: Bench['say'] = async (text) => (await world.say(SHOP, session, text, { token })).json;
  for (let order = 1; order <= 6; order += 1) {
    await say(`cancel order DS-1000${order}`);
    await say('yes');
  }
  const ok: Bench['ok'] = async (who, path, body) => world.ok(SHOP, who, path, body === undefined ? {} : { body });
  const { items } = await ok('demo-desk', CASES);
  assert.equal(items.length, 1);
  return {
    world, ok, say, at: `${CASES}/${items[0].id}`,
    async refused(status, who, path, body) {
      const answer = await world.ask(SHOP, who, path, body === undefined ? {} : { body });
      assert.equal(answer.status, status, `${who} ${path}: ${answer.text}`);
      return answer.text;
    },
    async streamed(text) {
      const answer = await world.call(SHOP, '/v1/chat/stream', { body: { sessionId: session, idempotencyKey: key(), input: { kind: 'text', text } }, token });
      return JSON.parse(/event: done\ndata: (.*)/.exec(answer.text)?.[1] ?? '{}');
    },
    fetched: async (after) => (await world.call(SHOP, '/v1/chat/messages', { body: { sessionId: session, ...(after === undefined ? {} : { after }) }, token })).json,
  };
}

test('queues take effect when a second person agrees to what is kept with them, and the change says it', async (t) => {
  const { ok, ask, decide, call } = await adminWorld(t);
  const answered = async (): Promise<unknown> => (await call(SHOP, '/v1/disclosure', { body: {} })).json.people;
  assert.equal(await answered(), undefined, 'a client is not told to ask for messages where nobody answers');
  const ends = async (who: string, path: string, body: JsonObject): Promise<number> => (await ask(SHOP, who, path, { body })).status;
  const wanted = { settings: QUEUES, version: 0, reason: 'people answer' };
  assert.equal(await ends('demo-operations', '/handoff/changes', wanted), 403);
  assert.equal(await ends('demo-admin', '/handoff/changes', { ...wanted, settings: { ...QUEUES, standard: 'nowhere' } }), 400);
  assert.equal(await ends('demo-admin', '/handoff/changes', { ...wanted, keeps: { text: 'nothing' } }), 400, 'what is kept is no choice of whoever asks');
  const { change } = await ok(SHOP, 'demo-admin', '/handoff/changes', { body: wanted });
  assert.deepEqual(change.payload.keeps, KEEPS);
  const { queues, standard } = QUEUES;
  const { change: short } = await ok(SHOP, 'demo-admin', '/handoff/changes', { body: { ...wanted, settings: { queues, standard } } });
  assert.deepEqual([short.payload.settings.waitHours, short.payload.settings.answerMinutes], [72, 15], 'who decides sees the times nobody named');
  assert.match(JSON.stringify(KEEPS), /text of conversations|what the customer wrote/i);
  assert.match(JSON.stringify(KEEPS), /90 days/);
  const seen = await ok(SHOP, 'demo-privacy', `/changes/${change.id}`);
  assert.deepEqual(seen.content, { current: null, wanted: { ...QUEUES, keeps: KEEPS } });
  assert.equal((await ok(SHOP, 'demo-privacy', '/handoff')).settings, null, 'asked for is not in force');
  assert.equal(await ends('demo-admin', `/changes/${change.id}/decision`, { approve: true }), 403, 'not by who asked');
  assert.equal(await ends('demo-risk', `/changes/${change.id}/decision`, { approve: true }), 403, 'nor by somebody who does not answer for personal data');
  await decide(SHOP, 'demo-admin', 'demo-privacy', change.id);
  assert.equal(await answered(), true);
  const now = await ok(SHOP, 'demo-auditor', '/handoff');
  assert.deepEqual([now.settings.queues[0].name, now.keeps], ['service', KEEPS]);
  const { change: late } = await ok(SHOP, 'demo-admin', '/handoff/off', { body: { version: 0, reason: 'seen before' } });
  assert.equal(await ends('demo-privacy', `/changes/${late.id}/decision`, { approve: true }), 200);
  assert.equal(await ends('demo-admin', `/changes/${late.id}/apply`, {}), 409, 'it was changed since it was seen');
  const { change: off } = await ok(SHOP, 'demo-admin', '/handoff/off', { body: { version: now.version, reason: 'no more' } });
  await decide(SHOP, 'demo-admin', 'demo-privacy', off.id);
  assert.equal((await ok(SHOP, 'demo-auditor', '/handoff')).settings, null);
  assert.equal(await answered(), true, 'what is open goes on to its end');
});

test('a change that hides or changes what is kept is none', async (t) => {
  const { server: { modules: { policy: { approvals }, store } } } = await adminWorld(t);
  const scope = tenantScope(SHOP);
  const { tenant } = (await store.platform.tenants.get(platformScope(), scope.tenantId)) as { tenant: Tenant };
  const submit = (payload: JsonObject): Promise<string> => withTenant(tenant, () => approvals.submit(scope, { kind: HANDOFF, payload, reason: 'people answer', maker: demoStaff('demo-admin', SHOP, ['tenant_admin']) }))
    .then(() => 'asked', ({ code }: { code: string }) => code);
  const keeps = { ...KEEPS } as JsonObject;
  assert.equal(await submit({ settings: QUEUES, replaces: 0, keeps }), 'asked');
  for (const payload of [{ settings: QUEUES, replaces: 0 }, { settings: QUEUES, replaces: 0, keeps: null }, { settings: QUEUES, replaces: 0, keeps: { ...keeps, ar: '' } }, { settings: null, replaces: 0, keeps }, { settings: QUEUES, keeps }, { settings: QUEUES, replaces: '0', keeps }]) {
    assert.equal(await submit(payload as JsonObject), 'validation_failed', Object.keys(payload).join());
  }
});

test('a person takes a request, talks with the customer and gives it back, and who did what is on record', { timeout: 5 * 60_000 }, async (t) => {
  const { world, at, ok, refused, say, fetched, streamed } = await bench(t);

  await t.test('the list says what waits and not who, and what was said is clear for nobody who has not taken it', async () => {
    const list = await ok('demo-desk', CASES);
    assert.equal(JSON.stringify(list).includes('cust-1'), false);
    assert.equal(list.items[0].queue, 'service');
    for (const who of ['demo-desk', 'demo-auditor']) {
      const text = JSON.stringify(await ok(who, at));
      assert.equal(text.includes('cust-1') || text.includes('DS-10006'), false, `${who}: ${text}`);
    }
    await refused(409, 'demo-desk', `${at}/message`, { text: 'Hello', key: key() });
    await refused(403, 'demo-auditor', `${at}/take`, {});
    await refused(404, 'demo-desk', `${CASES}/case_nobody_opened`);
  });

  await t.test('one person has it; the assistant is silent and the two talk', async () => {
    await ok('demo-desk', `${at}/take`, {});
    assert.match(await refused(409, 'demo-desk-2', `${at}/take`, {}), /"reason":"case_taken"/, 'the page has words of its own for it');
    const mine = await ok('demo-desk', at);
    assert.equal(mine.yours, true);
    assert.ok(mine.summary.done.some(({ action }: any) => action === 'orders.cancel_order'), JSON.stringify(mine.summary));
    assert.equal((await ok('demo-desk-2', at)).summary, '[masked]');
    assert.ok(JSON.stringify(mine).includes('DS-10006'));
    assert.equal(JSON.stringify(await ok('demo-desk-2', at)).includes('DS-10006'), false);
    assert.deepEqual(await ok('demo-desk', `${at}?seen=${mine.sequence}`), { id: mine.id, sequence: mine.sequence, yours: true, unchanged: true });
    const answer = await say(PRAISED);
    assert.deepEqual([answer.status, answer.text], ['with_person', '']);
    assert.ok(JSON.stringify(await ok('demo-desk', `${at}?seen=${mine.sequence}`)).includes(PRAISED));
    assert.deepEqual(await ok('demo-desk', `${at}/message`, { text: 'Your card 4111 1111 1111 1111 is fine', key: key() }), { sent: false, why: 'card_number' });
    await say('Do you wrap gifts?');
    await ok('demo-desk', `${at}/message`, { text: 'I look into it.', key: key() });
    await refused(403, 'demo-desk-2', `${at}/suggestions`, {});
    const [offered] = (await ok('demo-desk', `${at}/suggestions`, {})).items;
    assert.deepEqual([offered.kind, offered.text], ['approved', 'Yes. Wrapping a gift is free.']);
    assert.deepEqual(await ok('demo-desk', `${at}/message`, { text: offered.text, key: key(), suggestion: offered.id }), { sent: true });
    const { state, messages } = await fetched();
    assert.equal(state, 'taken');
    assert.deepEqual(messages.filter(({ from }: any) => from === 'person').map(({ text }: any) => text), ['I look into it.', 'Yes. Wrapping a gift is free.']);
    assert.equal(JSON.stringify(messages).includes('demo-desk'), false, 'the customer is told no sign-in name');
    await ok('demo-desk', `${at}/message`, { text: 'Is that all?', key: key() });
    const { status, handoff } = await streamed('Thank you.');
    assert.deepEqual([status, handoff?.state, handoff?.messages.at(-1)?.text], ['with_person', 'taken', 'Is that all?'], 'a streamed answer has it in its last event');
  });

  await t.test('it goes back to the assistant, who goes on; a reading is on record except for whoever has the request', async () => {
    await ok('demo-desk', `${at}/note`, { text: 'All is well.' });
    for (let index = 1; index < 50; index += 1) await ok('demo-desk', `${at}/note`, { text: `And note ${index}.` });
    assert.deepEqual(await ok('demo-desk', `${at}/end`, { as: 'to_assistant', note: 'Told them.' }), { done: true, noteKept: false }, 'it ends, and whoever ended it is told of the note');
    assert.notEqual((await say('track my order DS-10001')).status, 'with_person');
    const readings = (await world.ledger(SHOP, 'admin.personal_data.read')).filter(({ data }) => data['what'] === 'cases');
    assert.deepEqual(readings.map(({ data }) => [data['masked'], data['item'] === at.slice(CASES.length + 1)]), [[true, true], [true, true], [true, true], [true, true]]);
    const acts = (await world.ledger(SHOP)).filter(({ type }) => type.startsWith('runtime.case.'));
    const records = acts.map(({ type }) => type);
    assert.deepEqual(['opened', 'taken', 'message', 'note', 'closed'].filter((one) => !records.includes(`runtime.case.${one}`)), []);
    assert.doesNotMatch(JSON.stringify(acts), /red bicycle|look into it|Told them/);
  });
});

test('in every pack the plain ways to ask for a person open a case, in English and Arabic, and where nobody answers they are what they were', { timeout: 5 * 60_000 }, async (t) => {
  const tenants = ['demo-shop', 'demo-bank', 'demo-hotel'] as const;
  const world = await adminWorld(t, { tenants });
  const asks = async (tenant: string, customer: string, text: string): Promise<any> => {
    const token = world.token(tenant, customer);
    return (await world.say(tenant, await world.session(tenant, token), text, { token })).json;
  };
  for (const tenant of tenants) assert.notEqual((await asks(tenant, 'cust-0', 'I want to speak to a person')).status, 'handed_off', tenant);
  for (const tenant of tenants) {
    await world.twoPeople(tenant, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
    for (const [index, text] of ['I want to speak to a person', 'أريد التحدث مع موظف'].entries()) {
      const answer = await asks(tenant, `cust-${index + 1}`, text);
      assert.equal(answer.status, 'handed_off', `${tenant} ${text}: ${answer.text}`);
    }
    const { items } = await world.ok(tenant, 'demo-desk', CASES);
    assert.deepEqual(items.map(({ queue, reasons }: any) => [queue, reasons.map(({ why }: any) => why).join()]), [['service', 'asked'], ['service', 'asked']], tenant);
  }
});
