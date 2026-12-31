/** Calls in the hands of a tenant's staff: two people turn them on, on the words that say what passes through the provider, and one turns them off. Decision 0126. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fateOf } from '@ameen/control-plane';
import { withTenant } from '@ameen/kernel';
import { demoStaff } from '../lib/demo.mjs';
import { SETTINGS, SHOP, callWorld, scope } from './call-kit.js';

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

test('the archive of a tenant takes the setting and no call, and the list of personal data names every place of a call', () => {
  const list = readFileSync(new URL('../../docs/decisions/0113-where-personal-data-is.md', import.meta.url), 'utf8');
  assert.equal(fateOf('server.calls.settings').to, 'data');
  for (const place of ['server.calls', 'server.calls.codes', 'server.calls.linked']) assert.notEqual(fateOf(place).to, 'data', place);
  for (const place of ['server.calls', 'server.calls.codes', 'server.calls.linked', 'server.calls.settings']) assert.ok(list.includes(`\`${place}\``), place);
});
