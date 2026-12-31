/** The voice in the hands of a tenant's staff: two people turn it on, on the words that say what passes through the provider, and one turns it off. Decision 0125. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fateOf } from '@ameen/control-plane';
import { tenantScope } from '@ameen/kernel';
import { demoStaff } from '../lib/demo.mjs';
import { adminWorld } from './admin-helpers.js';
import { SHOP, inTenant } from './voice-kit.js';

const WANTED = { provider: 'offline', minutesPerDay: 60 };

test('nobody can speak until two people decided it, on exactly the words that say what passes through the provider', async (t) => {
  const world = await adminWorld(t, { tenants: [SHOP] });
  const { ok, ask, ledger, server } = world;
  const offered = async (): Promise<unknown> => (await world.call(SHOP, '/v1/disclosure', { body: {} })).json.voice;
  const first = await ok(SHOP, 'demo-admin', '/voice');
  assert.deepEqual([first.on, first.settings, first.version, first.choices, Object.keys(first.passes).sort()], [false, null, 0, ['offline'], ['ar', 'en']]);
  const asked = async (who: string, more: object = {}): Promise<number> => (await ask(SHOP, who, '/voice/changes', { method: 'POST', body: { ...WANTED, version: 0, reason: 'customers ask for it', ...more } })).status;
  assert.equal(await asked('demo-engineer'), 403);
  assert.equal(await asked('demo-admin', { provider: 'somebody' }), 400);
  assert.equal(await asked('demo-admin', { minutesPerDay: 0 }), 400);
  const { change } = await ok(SHOP, 'demo-admin', '/voice/changes', { body: { ...WANTED, version: 0, reason: 'customers ask for it' } });
  assert.equal(await offered(), undefined, 'asked for, and not decided');
  for (const who of ['demo-admin', 'demo-risk']) assert.equal((await ask(SHOP, who, `/changes/${change.id}/decision`, { method: 'POST', body: { approve: true } })).status, 403, who);
  const { content } = await ok(SHOP, 'demo-privacy', `/changes/${change.id}`);
  assert.deepEqual([content.current, content.wanted], [null, { ...WANTED, passes: first.passes }]);
  assert.match(content.wanted.passes.en, /pass through the speech provider/);
  await world.decide(SHOP, 'demo-admin', 'demo-privacy', change.id);
  assert.ok(await offered(), 'on');
  const now = await ok(SHOP, 'demo-auditor', '/voice');
  assert.deepEqual([now.on, now.settings, now.version], [true, WANTED, 1]);
  assert.deepEqual((await ledger(SHOP, 'voice.channel.configured')).at(-1)?.data, { on: true, changeId: change.id, settings: WANTED });

  const { policy: { approvals }, voice } = server.modules;
  const maker = demoStaff('demo-admin', SHOP, ['tenant_admin']) as never;
  await inTenant(world, () => assert.rejects(approvals.submit(tenantScope(SHOP), { kind: 'channel.voice.set', payload: { settings: WANTED, replaces: 1, passes: { ...voice.passes, en: 'Nothing passes through anybody.' } }, reason: 'x', maker }), { code: 'validation_failed' }));
});

test('one person turns the voice off at once; on again takes two', async (t) => {
  const world = await adminWorld(t, { tenants: [SHOP] });
  const { ok, ask, ledger, twoPeople } = world;
  const offered = async (): Promise<boolean> => (await world.call(SHOP, '/v1/disclosure', { body: {} })).json.voice !== undefined;
  await twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/voice/changes', { ...WANTED, version: 0 });
  assert.equal(await offered(), true);
  assert.equal((await ask(SHOP, 'demo-desk', '/voice/off', { method: 'POST', body: { reason: 'x' } })).status, 403);
  assert.deepEqual(await ok(SHOP, 'demo-security', '/voice/off', { body: { reason: 'a leak at the provider' } }), { wasOn: true });
  assert.equal(await offered(), false);
  assert.deepEqual((await ledger(SHOP, 'voice.channel.configured')).at(-1)?.data, { on: false, reason: 'a leak at the provider' });
  assert.deepEqual(await ok(SHOP, 'demo-security', '/voice/off', { body: { reason: 'again' } }), { wasOn: false });
  const { version } = await ok(SHOP, 'demo-admin', '/voice');
  await twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/voice/changes', { ...WANTED, version });
  assert.equal(await offered(), true);
});

test('the archive of a tenant takes the setting, and the list of personal data says what is new of a person', () => {
  const list = readFileSync(new URL('../../docs/decisions/0113-where-personal-data-is.md', import.meta.url), 'utf8');
  assert.equal(fateOf('server.voice').to, 'data');
  assert.ok(list.includes('`server.voice`'));
  assert.match(list, /`server\.sessions`[^\n]*agreed to speak/);
});
