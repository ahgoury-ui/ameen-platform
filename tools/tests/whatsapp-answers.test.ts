/** What goes out to the provider of WhatsApp: once, or known not to be known; and nothing when nothing may be sent. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { HOUR, REFS, SHOP, lines, said } from './whatsapp-kit.js';

const NUMBER = '971500000001';
const MISSING = /An earlier message to you may not have arrived/;
const reasons = (records: readonly { readonly data: Record<string, unknown> }[]): unknown[] => records.map(({ data }) => data['reason']);

test('an answer the provider says it did not take is tried again until it does, and arrives once', async (t) => {
  const { simulator, write, ledger } = await lines(t);
  const phone = simulator.phone(NUMBER);
  simulator.next({ do: 'refuse', status: 429, code: 130429 }, { do: 'refuse', status: 500, code: 2 });
  assert.equal((await write(phone, 'hello')).length, 1);
  assert.equal(simulator.requests.length, 3);
  assert.deepEqual(await ledger(SHOP, 'whatsapp.message.not_sent'), []);
  assert.doesNotMatch(said(await write(phone, 'hello')), MISSING);
});

for (const [name, fault] of [['was lost', { do: 'lose' }], ['cannot be read', { do: 'garbage' }], ['never came, as the message', { do: 'vanish' }]] as const) {
  test(`when the provider's answer ${name}, the message is not sent twice; the next answer says that one may be missing, and it is on record`, async (t) => {
    const { simulator, write, ledger } = await lines(t, { statuses: false });
    const phone = simulator.phone(NUMBER);
    simulator.next(fault);
    const arrived = await write(phone, 'hello');
    assert.equal(arrived.length, name.startsWith('never') ? 0 : 1);
    assert.equal(simulator.requests.length, arrived.length);
    assert.deepEqual(reasons(await ledger(SHOP, 'whatsapp.message.not_sent')), ['not_known']);
    assert.match(said(await write(phone, 'hello')), MISSING);
    assert.doesNotMatch(said(await write(phone, 'hello')), MISSING, 'it is said once');
  });
}

test('a status that comes for a message whose answer was lost says that it arrived after all', async (t) => {
  const { simulator, write } = await lines(t);
  const phone = simulator.phone(NUMBER);
  simulator.next({ do: 'lose' });
  await write(phone, 'hello');
  assert.doesNotMatch(said(await write(phone, 'hello')), MISSING);
});

test('what is refused for good is recorded and not tried again, and a status that comes late takes nothing back', async (t) => {
  const { simulator, write, quiet, ledger } = await lines(t);
  const phone = simulator.phone(NUMBER);
  simulator.next({ do: 'refuse', status: 400, code: 131026 });
  await write(phone, 'hello');
  assert.deepEqual([simulator.requests.length, reasons(await ledger(SHOP, 'whatsapp.message.not_sent'))], [1, ['refused']]);
  assert.match(said(await write(phone, 'hello')), MISSING);
  // Failed after it was taken, and then a `sent` that was on its way.
  const last = phone.last;
  assert.ok(last);
  for (const [status, code] of [['failed', 131026], ['sent', undefined]] as const) await simulator.status(last, status, NUMBER, code);
  await quiet();
  assert.match(said(await write(phone, 'hello')), MISSING);
});

test('after 24 hours nothing is sent, not even asked of the provider: the message that waited is recorded instead', async (t) => {
  const { simulator, later, quiet, ledger, now } = await lines(t);
  const phone = simulator.phone(NUMBER);
  await phone.say('hello', { at: now() - 24 * HOUR + 90_000 });
  await quiet();
  assert.equal(phone.received.length, 1);
  const before = simulator.requests.length;
  await later(60_000);
  await phone.say('hello', { at: now() - 24 * HOUR + 30_000 });
  await quiet();
  assert.equal(simulator.requests.length, before);
  assert.deepEqual(reasons(await ledger(SHOP, 'whatsapp.message.not_answered')), ['too_late']);
});

test('a tenant that turns the channel off is off at once: notices are not taken, and what waits is not answered', async (t) => {
  const { simulator, write, server, ledger } = await lines(t);
  const phone = simulator.phone(NUMBER);
  await write(phone, 'hello');
  const { settings } = server.modules.whatsapp;
  const scope = tenantScope(SHOP);
  assert.equal(await settings.off(scope, { actor: { kind: 'staff', id: 'demo-admin' }, reason: 'enough' }), true);
  assert.equal((await phone.say('hello')).status, 404);
  assert.equal(phone.received.length, 1);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.channel.configured')).map(({ data }) => data['on']), [true, false]);
});

test('a message that waits when the channel is turned off is not answered, and that is on record; turned on again, it is not answered either', async (t) => {
  const { simulator, server, ledger, quiet, later } = await lines(t);
  const phone = simulator.phone(NUMBER);
  const scope = tenantScope(SHOP);
  const { settings } = server.modules.whatsapp;
  const by = { kind: 'staff', id: 'demo-admin' } as const;
  // The provider takes nothing, so the answer is there and waits.
  simulator.next(...[1, 2, 3, 4].map(() => ({ do: 'refuse', status: 500, code: 2 }) as const));
  await phone.say('hello');
  for (const end = Date.now() + 30_000; simulator.requests.length < 4; await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end);
  await settings.off(scope, { actor: by, reason: 'enough' });
  const waits = async (): Promise<number> => (await server.modules.store.storage.kv.list(scope, 'server.whatsapp.inbox', {})).items.length;
  assert.equal(await waits(), 1);
  await later(60_000);
  await quiet();
  assert.deepEqual([phone.received.length, simulator.requests.length], [0, 4]);
  assert.deepEqual(reasons(await ledger(SHOP, 'whatsapp.message.not_answered')), ['channel_off']);
  await settings.set(scope, REFS, { actor: by, changeId: 'again', replaces: (await settings.view(scope)).version });
  await later(60_000);
  await quiet();
  assert.deepEqual([phone.received.length, simulator.requests.length, await waits()], [0, 4, 0]);
});
