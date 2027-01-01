/** Calls in the hands of a tenant's staff: two people turn them on, on the words that say what passes through the provider, and one turns them off. Decision 0126. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fateOf } from '@ameen/control-plane';
import { withTenant } from '@ameen/kernel';
import { callWords } from '@ameen/channels';
import { actionsOf } from '../lib/call-simulator-telnyx.mjs';
import { createCallSimulator } from '../lib/call-simulator.mjs';
import { demoStaff } from '../lib/demo.mjs';
import { NUMBER, SECRET, SETTINGS, SHOP, callWorld, said, scope } from './call-kit.js';

test('nobody can call until two people decided it, on exactly the words that say what passes through the provider; one turns it off at once', async (t) => {
  const world = await callWorld(t, { off: true });
  const { ok, ask, ledger, simulator, server } = world;
  /** Whether somebody who calls is answered. */
  const answered = async (): Promise<boolean> => (await simulator.call().dial()).length > 0;
  const first = await ok(SHOP, 'demo-admin', '/calls');
  assert.deepEqual([first.on, first.settings, first.version, first.answerPath, first.eventPath, Object.keys(first.passes).sort()], [false, null, 0, '/v1/calls/answer', '/v1/calls/event', ['ar', 'en']]);
  const asked = async (who: string, more: object = {}): Promise<number> => (await ask(SHOP, who, '/calls/changes', { method: 'POST', body: { ...SETTINGS, version: 0, reason: 'customers call', ...more } })).status;
  assert.equal(await asked('demo-engineer'), 403);
  for (const [what, more] of [['no number', { number: 'sip:me' }], ['the secret of another tenant', { signatureSecretRef: 'env:demo-hotel_SIGNS' }], ['a secret in place of its name', { signatureSecretRef: 'signing-secret-of-the-shop' }], ['no minutes', { minutesPerDay: 0 }]] as const) assert.equal(await asked('demo-admin', more), 400, what);
  const { change } = await ok(SHOP, 'demo-admin', '/calls/changes', { body: { ...SETTINGS, version: 0, reason: 'customers call' } });
  assert.equal(await answered(), false, 'asked for, and not decided');
  for (const who of ['demo-admin', 'demo-risk']) assert.equal((await ask(SHOP, who, `/changes/${change.id}/decision`, { method: 'POST', body: { approve: true } })).status, 403, who);
  const { content } = await ok(SHOP, 'demo-privacy', `/changes/${change.id}`);
  assert.deepEqual([content.current, content.wanted], [null, { ...SETTINGS, passes: first.passes }]);
  await world.decide(SHOP, 'demo-admin', 'demo-privacy', change.id);
  assert.equal(await answered(), true);
  assert.deepEqual((await ledger(SHOP, 'call.channel.configured')).at(-1)?.data, { on: true, changeId: change.id, settings: SETTINGS });

  const { policy: { approvals }, calls } = server.modules;
  const maker = demoStaff('demo-admin', SHOP, ['tenant_admin']) as never;
  await withTenant(world.tenant, () => assert.rejects(approvals.submit(scope, { kind: 'channel.calls.set', payload: { settings: SETTINGS, replaces: 1, passes: { ...calls.passes, en: 'Nothing passes through anybody.' } }, reason: 'x', maker }), { code: 'validation_failed' }));

  assert.equal((await ask(SHOP, 'demo-desk', '/calls/off', { method: 'POST', body: { reason: 'x' } })).status, 403);
  assert.deepEqual(await ok(SHOP, 'demo-security', '/calls/off', { body: { reason: 'the number was abused' } }), { wasOn: true });
  assert.equal(await answered(), false);
  assert.deepEqual((await ledger(SHOP, 'call.channel.configured')).at(-1)?.data, { on: false, reason: 'the number was abused' });
  assert.deepEqual(await ok(SHOP, 'demo-security', '/calls/off', { body: { reason: 'again' } }), { wasOn: false });
  const { version } = await ok(SHOP, 'demo-admin', '/calls');
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/calls/changes', { ...SETTINGS, version });
  assert.equal(await answered(), true);

  // Turned off while a change waits for the second person: what they saw is not there any more, and it stays off.
  const other = { ...SETTINGS, minutesPerDay: 5 };
  const late = (await ok(SHOP, 'demo-admin', '/calls/changes', { body: { ...other, version: (await ok(SHOP, 'demo-admin', '/calls')).version, reason: 'fewer minutes' } })).change;
  await ok(SHOP, 'demo-security', '/calls/off', { body: { reason: 'abused again' } });
  const decided = await ask(SHOP, 'demo-privacy', `/changes/${late.id}/decision`, { method: 'POST', body: { approve: true, reason: 'fine' } });
  await ask(SHOP, 'demo-admin', `/changes/${late.id}/apply`, { method: 'POST', body: {} });
  assert.equal((await ok(SHOP, 'demo-admin', '/calls')).on, false, JSON.stringify(decided.json));
  assert.equal(await answered(), false);
  assert.deepEqual((await ledger(SHOP, 'call.channel.configured')).at(-1)?.data, { on: false, reason: 'abused again' });
  await withTenant(world.tenant, async () => {
    const { version: now } = await calls.settings.view(scope);
    await assert.rejects(calls.settings.set(scope, SETTINGS, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: now - 1 }), { code: 'conflict' });
  });
});

test('the provider is part of what two people decide, each on the words of that one; what was set before there were two is Vonage\'s and goes on; with another provider the first is believed no longer', async (t) => {
  const world = await callWorld(t, { form: 'telnyx', off: true });
  const { ok, ask, ledger, simulator, server, settings } = world;
  const { calls, policy: { approvals }, store } = server.modules;
  const { publicKey } = settings as { publicKey: string };
  // As it was written before a provider was named.
  await store.storage.kv.set(scope, 'server.calls.settings', 'settings', { ...SETTINGS, on: true, changedAt: '2026-12-31T00:00:00.000Z' });
  const before = await ok(SHOP, 'demo-admin', '/calls');
  assert.deepEqual([before.on, before.provider, before.settings, before.passes], [true, 'vonage', SETTINGS, before.passesBy.vonage]);
  const vonage = createCallSimulator({ secret: SECRET, number: NUMBER, ask: simulator.ask });
  assert.ok((await vonage.call().dial()).length > 0);
  assert.deepEqual(await simulator.call().dial().then(said), callWords('cut', 'en'), 'who is not the provider of this tenant is not believed');

  for (const who of ['Telnyx', 'Google']) for (const language of ['en', 'ar']) assert.ok(before.passesBy.telnyx[language].includes(who), `${who} is named in ${language}`);
  const status = async (body: object): Promise<number> => (await ask(SHOP, 'demo-admin', '/calls/changes', { method: 'POST', body: { version: before.version, reason: 'another line', ...body } })).status;
  const wrong: Readonly<Record<string, object>> = {
    'a provider nobody knows': { ...settings, provider: 'somebody' }, 'no key': { ...settings, publicKey: undefined }, 'an API key in place of the public one': { ...settings, publicKey: 'KEY0000-not-a-public-key' },
    'a key in the right form that the line would refuse at every call': { ...settings, publicKey: Buffer.alloc(32).toString('base64') },
    'the way of the other one': { ...SETTINGS, provider: 'telnyx' }, 'both ways at once': { ...settings, signatureSecretRef: SETTINGS.signatureSecretRef }, 'a key for the other one': { ...SETTINGS, publicKey }, 'nothing by which it is known': { number: NUMBER, minutesPerDay: 1 },
  };
  for (const [what, body] of Object.entries(wrong)) assert.equal(await status(body), 400, what);
  const maker = demoStaff('demo-admin', SHOP, ['tenant_admin']) as never;
  for (const [wanted, words] of [[settings, calls.passesBy.vonage], [SETTINGS, calls.passesBy.telnyx]] as const) await withTenant(world.tenant, () => assert.rejects(approvals.submit(scope, { kind: 'channel.calls.set', payload: { settings: { ...wanted }, replaces: before.version, passes: { ...words } }, reason: 'x', maker }), { code: 'validation_failed' }));

  const { change } = await ok(SHOP, 'demo-admin', '/calls/changes', { body: { ...settings, version: before.version, reason: 'another line' } });
  const { content } = await ok(SHOP, 'demo-privacy', `/changes/${change.id}`);
  assert.deepEqual(content.wanted, { ...settings, passes: before.passesBy.telnyx });
  await world.decide(SHOP, 'demo-admin', 'demo-privacy', change.id);
  assert.deepEqual((await ledger(SHOP, 'call.channel.configured')).at(-1)?.data, { on: true, changeId: change.id, settings });
  const now = await ok(SHOP, 'demo-admin', '/calls');
  assert.deepEqual([now.provider, now.settings, now.passes], ['telnyx', settings, now.passesBy.telnyx]);
  assert.match(said(await simulator.call().dial()), /automated assistant/);
  assert.deepEqual(await vonage.call().dial(), []);
  assert.deepEqual(await ok(SHOP, 'demo-security', '/calls/off', { body: { reason: 'the test is over' } }), { wasOn: true });
  assert.equal(said(await simulator.call().dial()), callWords('cut', 'en'));
});

test('the archive of a tenant takes the setting and no call, and the list of personal data names every place of a call', () => {
  const list = readFileSync(new URL('../../docs/decisions/0113-where-personal-data-is.md', import.meta.url), 'utf8');
  assert.equal(fateOf('server.calls.settings').to, 'data');
  for (const place of ['server.calls', 'server.calls.codes', 'server.calls.linked']) assert.notEqual(fateOf(place).to, 'data', place);
  for (const place of ['server.calls', 'server.calls.codes', 'server.calls.linked', 'server.calls.settings']) assert.ok(list.includes(`\`${place}\``), place);
});

test('what the guide gives the owner for when nobody can be reached is a document of Telnyx, and says what a call says that is cut off, in both languages', () => {
  const guide = readFileSync(new URL('../../docs/guides/telephone.md', import.meta.url), 'utf8');
  const document = /```xml\n(.+)\n```/.exec(guide)?.[1] ?? '';
  assert.deepEqual(actionsOf(document).map(({ text }) => text).filter(Boolean), [callWords('cut', 'en'), callWords('cut', 'ar')]);
});
