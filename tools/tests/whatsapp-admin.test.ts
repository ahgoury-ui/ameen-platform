/** The WhatsApp channel in the hands of a tenant's staff: two people turn it on, one turns it off, and a number leads to the person. Decision 0124. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fateOf } from '@ameen/control-plane';
import { tenantScope } from '@ameen/kernel';
import { SECRETS, SHOP, REFS, WEBHOOK, lines, said } from './whatsapp-kit.js';
import { demoStaff } from '../lib/demo.mjs';

const NUMBER = '971500000001';
const GROUPS = ['', '.people', '.numbers', '.linked', '.inbox', '.seen', '.busy', '.sent', '.signins', '.lines'];

test('nobody is answered by WhatsApp until two people decided it, on exactly the words that say what passes through the provider', async (t) => {
  const world = await lines(t, { off: true });
  const { simulator, write, ok, ask, ledger, server } = world;
  const phone = simulator.phone(NUMBER);
  assert.equal((await phone.say('hello')).status, 404, 'off: nothing is taken');
  const first = await ok(SHOP, 'demo-admin', '/whatsapp');
  assert.deepEqual([first.on, first.settings, first.version, first.webhook, Object.keys(first.passes).sort()], [false, null, 0, WEBHOOK, ['ar', 'en']]);

  const asked = async (who: string, more: object = {}): Promise<any> => ask(SHOP, who, '/whatsapp/changes', { method: 'POST', body: { ...REFS, version: 0, reason: 'customers write there', ...more } });
  assert.equal((await asked('demo-engineer')).status, 403);
  assert.equal((await asked('demo-admin', { accessTokenRef: 'env:demo-hotel_TOKEN' })).status, 400, 'a secret of another tenant');
  assert.equal((await asked('demo-admin', { accessTokenRef: SECRETS['demo-shop_TOKEN'] })).status, 400, 'a secret in place of where it lies');
  const { change } = await ok(SHOP, 'demo-admin', '/whatsapp/changes', { body: { ...REFS, version: 0, reason: 'customers write there' } });
  assert.equal((await phone.say('hello')).status, 404, 'asked for, and not decided');
  for (const who of ['demo-admin', 'demo-risk']) assert.equal((await ask(SHOP, who, `/changes/${change.id}/decision`, { method: 'POST', body: { approve: true } })).status, 403, who);
  const { content } = await ok(SHOP, 'demo-privacy', `/changes/${change.id}`);
  assert.deepEqual([content.current, content.wanted], [null, { ...REFS, passes: first.passes }]);
  assert.match(content.wanted.passes.en, /passes through the provider/);
  await world.decide(SHOP, 'demo-admin', 'demo-privacy', change.id);

  assert.match(said(await write(phone, 'hello')), /automated assistant/, 'on');
  const now = await ok(SHOP, 'demo-auditor', '/whatsapp');
  assert.deepEqual([now.on, now.settings, now.version], [true, REFS, 1]);
  const entry = (await ledger(SHOP, 'whatsapp.channel.configured')).at(-1);
  assert.deepEqual([entry?.data['on'], entry?.data['changeId']], [true, change.id]);
  for (const secret of Object.values(SECRETS)) assert.equal(JSON.stringify([now, entry, world.log]).includes(secret), false);

  // Words other than those that hold cannot be put to anybody.
  const { policy: { approvals }, whatsapp } = server.modules;
  const maker = demoStaff('demo-admin', SHOP, ['tenant_admin']) as never;
  await assert.rejects(approvals.submit(tenantScope(SHOP), { kind: 'channel.whatsapp.set', payload: { settings: REFS, replaces: 1, passes: { ...whatsapp.passes, en: 'Nothing passes through anybody.' } }, reason: 'x', maker }), { code: 'validation_failed' });
});

test('one person turns the channel off, and from that moment nothing is taken or sent; on again takes two', async (t) => {
  const { simulator, write, ok, ask, quiet, sent, ledger, twoPeople } = await lines(t);
  const phone = simulator.phone(NUMBER);
  await write(phone, 'hello');
  assert.equal((await ask(SHOP, 'demo-desk', '/whatsapp/off', { method: 'POST', body: { reason: 'x' } })).status, 403);
  const before = sent.length;
  assert.deepEqual(await ok(SHOP, 'demo-privacy', '/whatsapp/off', { body: { reason: 'a leak at the provider' } }), { wasOn: true });
  assert.equal((await phone.say('are you there')).status, 404);
  await quiet();
  assert.equal(sent.length, before);
  assert.equal((await ledger(SHOP, 'whatsapp.channel.configured')).at(-1)?.data['reason'], 'a leak at the provider');
  assert.deepEqual(await ok(SHOP, 'demo-security', '/whatsapp/off', { body: { reason: 'again' } }), { wasOn: false });
  const { version, settings } = await ok(SHOP, 'demo-admin', '/whatsapp');
  assert.equal(settings, null);
  await twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/whatsapp/changes', { ...REFS, version });
  assert.match(said(await write(phone, 'hello again')), /./);
});

test('a number leads whoever is responsible for privacy to the person, on record and without the number in it', async (t) => {
  const { simulator, write, ok, ask, ledger, lineOf, log } = await lines(t);
  await write(simulator.phone(NUMBER), 'hello');
  assert.equal((await ask(SHOP, 'demo-admin', '/whatsapp/number', { method: 'POST', body: { number: NUMBER } })).status, 200);
  assert.equal((await ask(SHOP, 'demo-desk', '/whatsapp/number', { method: 'POST', body: { number: NUMBER } })).status, 403);
  const { customer } = await ok(SHOP, 'demo-privacy', '/whatsapp/number', { body: { number: '+971 50 000 0001' } });
  assert.equal(customer, await lineOf(NUMBER));
  const { request } = await ok(SHOP, 'demo-privacy', '/data-requests', { body: { subjectId: customer, type: 'access', channel: 'whatsapp' } });
  assert.match(JSON.stringify(await ok(SHOP, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} })), new RegExp(NUMBER));
  const read = (await ledger(SHOP, 'admin.personal_data.read')).filter(({ data }) => data['what'] === 'whatsapp');
  assert.equal(read.length, 2);
  assert.equal(JSON.stringify([read, log]).includes(NUMBER), false);
});

test('the archive of a tenant takes the settings of the channel, and says of everything else of it why it stays; the list of personal data names each group', () => {
  const list = readFileSync(new URL('../../docs/decisions/0113-where-personal-data-is.md', import.meta.url), 'utf8');
  for (const name of GROUPS) assert.ok(list.includes(`\`server.whatsapp${name}\``), name);
  assert.deepEqual(GROUPS.map((name) => fateOf(`server.whatsapp${name}`).to), ['data', ...GROUPS.slice(1).map(() => 'left')]);
});
