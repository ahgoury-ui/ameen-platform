/** A person answers a customer who is on WhatsApp: what they write arrives once, where it may be read, and staff are told when it cannot be sent. Decisions 0123 and 0124. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope, withTenant, type JsonObject } from '@ameen/kernel';
import { QUEUES, watched, type Before } from './admin-helpers.js';
import { HOUR, SHOP, lines, said } from './whatsapp-kit.js';
import { key } from './server-helpers.js';

const ANSWER = 'Good morning. I look into it.';

async function desk(t: TestContext) {
  const world = await lines(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
  const phone = world.simulator.phone('971500000001');
  const ok = (path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, 'demo-desk', path, body === undefined ? {} : { body });
  /** Takes the one request that waits. */
  const take = async (): Promise<string> => {
    const { items } = await ok('/cases');
    assert.equal(items.length, 1, JSON.stringify(items));
    await ok(`/cases/${items[0].id}/take`, {});
    return `/cases/${items[0].id}`;
  };
  /** What staff write is sent by a job, right after it was written. */
  const until = async (what: string, met: () => boolean | Promise<boolean>): Promise<void> => {
    for (const end = Date.now() + 30_000; !(await met()); await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, what);
    await world.quiet();
  };
  return { ...world, phone, until, desk: ok, take, tell: (at: string, text: string, own = key()) => world.ask(SHOP, 'demo-desk', `${at}/message`, { body: { text, key: own } }) };
}

test('a person takes over: their words arrive once with their name, what the customer writes reaches them, and the assistant is silent until they are done', async (t) => {
  const { phone, write, take, tell, desk: ok, enter, until } = await desk(t);
  await enter(phone, 'cust-1');
  await write(phone, 'I want to speak to a person');
  const at = await take();
  const before = phone.received.length;
  const own = key();
  assert.deepEqual([(await tell(at, ANSWER, own)).status, (await tell(at, ANSWER, own)).status], [200, 200]);
  await until('it arrives', () => phone.last?.text.includes(ANSWER) === true);
  const [begins, ...rest] = phone.received.slice(before).map(({ text }) => text);
  assert.match(String(begins), /answers you from here on, and not the automated assistant/);
  assert.deepEqual(rest, [`Customer service:\n${ANSWER}`]);
  assert.deepEqual(await write(phone, 'It is about my red bicycle'), []);
  const { lines: talk } = await ok(at);
  assert.ok(talk.some(({ from, text }: any) => from === 'customer' && text === 'It is about my red bicycle'));
  assert.equal(phone.received.filter(({ text }) => text.includes(ANSWER)).length, 1);
  await ok(`${at}/end`, { as: 'to_assistant' });
  assert.match(said(await write(phone, 'hello')), /How can I help/);
  assert.equal(phone.received.filter(({ text }) => text.includes(ANSWER)).length, 1);
});

test('a button that was pressed is used up also while a person answers, and one that was not is still there', async (t) => {
  const { phone, write, press, take, until } = await desk(t);
  await write(phone, 'I want to speak to a person');
  await take();
  await until('it is told', () => phone.last?.text.includes('answers you from here on') === true);
  // Silent: a person has it. The button of the request is still good.
  assert.deepEqual(await write(phone, 'It is about my red bicycle'), []);
  const first = said(await press(phone, 'I no longer need a person'));
  assert.doesNotMatch(first, /earlier question/);
  assert.match(said(await press(phone, 'I no longer need a person')), /That button belongs to an earlier question/);
});

test('a press that a person cannot answer is said to change nothing, and is used up with that', async (t) => {
  const { phone, write, press, take, enter, until } = await desk(t);
  await enter(phone, 'cust-1');
  await write(phone, 'I want to speak to a person');
  await write(phone, 'cancel my order DS-20417');
  await take();
  await until('it is told', () => phone.last?.text.includes('answers you from here on') === true);
  assert.match(said(await press(phone, 'Confirm')), /A press on an earlier card changes nothing/);
  assert.match(said(await press(phone, 'Confirm')), /That button belongs to an earlier question/);
});

test('what was written for somebody who is signed in waits when that has ended; the line is told that it waits, once, and whoever signs in again is given it', async (t) => {
  const { phone, write, take, tell, enter, until, digitsOf, server, tenant, lineOf } = await desk(t);
  await enter(phone, 'cust-1');
  await write(phone, 'I want to speak to a person');
  const at = await take();
  await write(phone, 'sign out');
  const before = phone.received.length;
  await tell(at, 'Your refund is AED 99.00');
  await until('it is told', () => phone.received.length > before && phone.last?.url !== undefined);
  const told = phone.received.slice(before);
  assert.doesNotMatch(JSON.stringify(told), /99\.00|refund/);
  assert.match(said(told), /A message for you waits until you sign in/);
  assert.equal(told.filter(({ url }) => url !== undefined).length, 1);
  // Also when the sign-in ended after the case had looked: the channel looks itself, right before it sends.
  const address = await lineOf('971500000001');
  const { outbound } = server.modules.whatsapp;
  await withTenant(tenant, () => assert.rejects(outbound.send(tenantScope(SHOP), { channel: { kind: 'whatsapp', address }, customerId: 'cust-1' } as never, { id: 'm-1', caseId: 'c-1', from: 'person', text: 'Your refund is AED 99.00', at: new Date().toISOString() } as never), { details: { final: true, reason: 'signed_out' } }));
  const given = await write(phone, await digitsOf(String(told.at(-1)?.url), 'cust-1'));
  assert.match(said(given), /You are signed in here[\s\S]*Your refund is AED 99\.00|Your refund is AED 99\.00[\s\S]*You are signed in here/);
  assert.equal(phone.received.filter(({ text }) => text.includes('99.00')).length, 1);
});

test('after 24 hours nothing is sent to the customer: staff see it at the message, with the reason, and it goes when the customer writes again', async (t) => {
  const { phone, write, take, tell, desk: ok, simulator, later, until } = await desk(t);
  await write(phone, 'I want to speak to a person');
  const at = await take();
  await later(25 * HOUR);
  const asked = simulator.requests.length;
  await tell(at, ANSWER);
  await until('staff see why', async () => /window_closed/.test(JSON.stringify((await ok(at)).lines)));
  assert.equal(simulator.requests.length, asked, 'the provider is not even asked');
  await write(phone, 'is anybody there');
  assert.equal(phone.received.filter(({ text }) => text.includes(ANSWER)).length, 1);
});

test('the line is told that a message waits, once and with a link that can be used, also when the store fails at any write of that', async (t) => {
  let run: Before | undefined;
  const world = await lines(t, { wrapStore: watched((call, args) => run?.(call, args)) });
  const { simulator, write, tenant, lineOf, page, server } = world;
  const { outbound } = server.modules.whatsapp;
  let moments = 0;
  for (let gone = 1; ; gone += 1) {
    const phone = simulator.phone(`9715000${String(gone).padStart(5, '0')}`);
    await write(phone, 'hello');
    const to = { channel: { kind: 'whatsapp', address: await lineOf(phone.number) }, customerId: 'cust-1' } as never;
    const before = phone.received.length;
    let writes = 0;
    run = (call, args) => {
      if (/^kv\.(set|delete)$/.test(call) && /^server\.whatsapp/.test(String(args[1])) && (writes += 1) === gone) throw new Error('the store is gone');
    };
    // As the case does it: at every look, until the customer has the message.
    for (let look = 0; look < 3; look += 1) await withTenant(tenant, async () => outbound.waits?.(tenantScope(SHOP), to, 'c-1.1')).catch(() => undefined);
    run = undefined;
    const told = phone.received.slice(before);
    assert.equal(told.length, 1, `write ${gone}`);
    const { pathname, search } = new URL(String(told[0]?.url));
    assert.equal((await page(`${pathname}${search}`)).status, 200, `the link, write ${gone}`);
    if (writes < gone) break;
    moments += 1;
  }
  assert.ok(moments >= 5, String(moments));
});
