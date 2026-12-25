/** The configuration of a tenant as a signed bundle: that it brings a tenant back, that nothing passes in it that would not pass alone, and that nothing else than what was exported is taken. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type JsonObject } from '@ameen/kernel';
import { PLATFORM, adminWorld } from './admin-helpers.js';
import { QUIET, SETTINGS, SHOP, furnish, outAndBack, reply, type Bundle } from './admin-tenant.js';

test('export, wipe, import: the tenant is the same in everything that can be configured, and serves its customers again', async (t) => {
  let ahead = 0;
  const world = await adminWorld(t, { settings: SETTINGS, server: { clock: { now: () => Date.now() + ahead }, transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' } } });
  await outAndBack(world, (ms) => void (ahead += ms));
});

test('a bundle that was changed, is another tenant\'s, is of another format or is no bundle is refused before anything of it is read, and the refusal is on record', async (t) => {
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-clinic'], settings: SETTINGS });
  const { ok, ask } = world;
  const { bundle } = (await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} })) as { bundle: Bundle };
  const { bundle: foreign } = (await ok('demo-clinic', 'demo-admin', '/bundle/export', { body: {} })) as { bundle: Bundle };
  const roles = [{ subject: { kind: 'staff', id: 'mallory' }, roles: ['tenant_admin'], status: 'active' }];
  const deep = JSON.parse(`${'{"a":'.repeat(60)}1${'}'.repeat(60)}`) as JsonObject;
  const cases: Record<string, readonly [value: JsonObject, reason: string]> = {
    'a role added': [{ ...bundle, content: { ...bundle.content, roles } }, 'content_changed'],
    'a role added and the digest made to fit': [{ ...bundle, content: { ...bundle.content, roles }, manifest: { ...bundle.manifest, content: `sha-256:${'A'.repeat(43)}` } }, 'signature_invalid'],
    'another tenant\'s': [foreign, 'other_tenant'],
    'another tenant\'s with the name changed': [{ ...foreign, manifest: { ...foreign.manifest, tenantId: SHOP } }, 'signature_invalid'],
    'an older format': [{ ...bundle, format: 'ameen.tenant-bundle-v0' }, 'other_format'],
    'no signature': [{ ...bundle, signature: {} }, 'signature_invalid'],
    'something more': [{ ...bundle, note: 'hello' }, 'not_a_bundle'],
    'nothing': [{}, 'other_format'],
  };
  for (const [what, [value, reason]] of Object.entries(cases)) {
    const answer = await ask(SHOP, 'demo-admin', '/bundle', { body: { bundle: value } });
    assert.equal(answer.status, 400, `${what}: ${answer.status} ${answer.text}`);
    assert.equal((await world.ledger(SHOP, 'config.bundle.refused')).at(-1)?.data['reason'], reason, what);
  }
  // Names that reach into prototypes and values without end do not come as far.
  for (const value of [deep, JSON.parse('{"__proto__":{"polluted":true}}') as JsonObject]) assert.equal((await ask(SHOP, 'demo-admin', '/bundle', { body: { bundle: value } })).status, 400);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  assert.equal((await ask(SHOP, 'demo-admin', '/bundle', { body: { bundle: { ...bundle, padding: 'x'.repeat(2_200_000) } } })).status, 400);
  assert.equal((await world.ledger(SHOP, 'config.bundle.refused')).at(-1)?.data['reason'], 'too_large');
  // Refused by the size it states. The bytes are not sent: the connection closes on them, and the answer could be lost with it.
  assert.equal((await ask(SHOP, 'demo-admin', '/bundle/compare', { body: { digest: 'x' }, headers: { 'content-length': '600000' } })).status, 413);
  assert.equal((await ok(SHOP, 'demo-admin', '/roles')).items.some((one: any) => one.subject.id === 'mallory'), false);
});

test('a bundle is no way around the approval of what is in it: roles, issuers and the rest need whoever they need alone, on both sides', async (t) => {
  const world = await adminWorld(t, { settings: SETTINGS });
  const { ok, ask } = world;
  const take = async (): Promise<string> => (await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle: (await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} })).bundle } })).digest;
  const plain = await take();
  await world.put(SHOP, 'demo-admin', '/roles', { kind: 'staff', subject: 'demo-engineer', roles: ['tenant_admin'] });
  const withRole = await take();
  await world.put(SHOP, 'demo-admin', '/roles', { kind: 'staff', subject: 'demo-engineer', roles: [] });
  const request = (who: string, digest: string) => ask(SHOP, who, '/bundle/changes', { body: { digest, reason: 'for the test' } });

  // Whoever may propose a change of settings, and not hand out roles, may not do it with a bundle, nor approve it.
  assert.equal((await request('demo-business', withRole)).status, 403);
  const { change } = (await request('demo-admin', withRole)).json;
  assert.equal((await ask(SHOP, 'demo-risk', `/changes/${change.id}/decision`, { body: { approve: true } })).status, 403);
  assert.equal((await ask(SHOP, 'demo-admin', `/changes/${change.id}/decision`, { body: { approve: true } })).status, 403, 'nor the maker');
  // It does not say what it is not for to somebody who may not see it.
  const seen = await ok(SHOP, 'demo-business', '/bundle/compare', { body: { digest: withRole } });
  assert.deepEqual(seen.items, [{ part: 'roles' }]);

  // The approved one does not hold any more once something else was changed, not even something small.
  await ok(SHOP, 'demo-admin-2', `/changes/${change.id}/decision`, { body: { approve: true } });
  await world.put(SHOP, 'demo-admin', '/tenant/access', { anonymousCustomers: false });
  assert.equal((await ask(SHOP, 'demo-admin', `/changes/${change.id}/apply`, { body: {} })).status, 409);
  assert.equal((await ok(SHOP, 'demo-admin', '/roles')).items.find((one: any) => one.subject.id === 'demo-engineer').roles.length, 0);

  // Going back is a change like any other: one person cannot, and there is nothing to go back to before the first.
  assert.equal((await ask(SHOP, 'demo-admin', '/bundle/rollback', { body: { reason: 'go back' } })).status, 404);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-admin-2', '/bundle/changes', { digest: plain });
  const { change: back } = await ok(SHOP, 'demo-admin', '/bundle/rollback', { body: { reason: 'go back' } });
  assert.equal(back.status, 'pending');
  assert.equal((await ask(SHOP, 'demo-admin', `/changes/${back.id}/apply`, { body: {} })).status, 409);
  await world.decide(SHOP, 'demo-admin', 'demo-admin-2', back.id);
  assert.equal((await ok(SHOP, 'demo-admin', '/tenant')).access.anonymousCustomers, false);
  // Two people who both ask for the same at one moment make it once.
  const { change: twice } = await ok(SHOP, 'demo-admin', '/bundle/changes', { body: { digest: plain, reason: 'once' } });
  await ok(SHOP, 'demo-admin-2', `/changes/${twice.id}/decision`, { body: { approve: true } });
  const both = await Promise.all(['demo-admin', 'demo-admin-2'].map((who) => ask(SHOP, who, `/changes/${twice.id}/apply`, { body: {} })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
});

test('a restore that stops half way leaves a place that serves nobody, and a second one completes it', async (t) => {
  let ahead = 0;
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-clinic'], settings: SETTINGS, server: { clock: { now: () => Date.now() + ahead } } });
  const { ok, ask, twoPeople } = world;
  await furnish(world);
  const at = `/platform/tenants/${SHOP}`;
  const { bundle } = (await ok(PLATFORM, 'demo-owner', `${at}/export`, { body: {} })) as { bundle: Bundle };
  const { tenant: { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...record }, version } = await ok(PLATFORM, 'demo-owner', at);
  const suspended = await ok(PLATFORM, 'demo-owner', at, { method: 'PUT', body: { tenant: { ...record, status: 'suspended' }, version } });
  // A place that is taken is not restored into.
  assert.equal((await ask(PLATFORM, 'demo-owner', `${at}/restore`, { body: { bundle, reason: 'over it' } })).status, 409);
  ahead += QUIET;
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/erase`, { version: suspended.version });
  // Meanwhile another tenant holds the issuer of the bundle. An issuer speaks for one tenant.
  const issuer = bundle.content['issuers'].find((one: any) => one.subjectKind === 'customer');
  const identity = (tenant: string, body: JsonObject): Promise<unknown> => twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${tenant}/identity`, body);
  const clinic = (await ok('demo-clinic', 'demo-auditor', '/issuers')).items.find((one: any) => one.subjectKind === 'customer');
  await identity('demo-clinic', { change: 'remove-issuer', issuer: clinic.issuer });
  await identity('demo-clinic', { change: 'set-issuer', config: issuer });
  const { change } = await ok(PLATFORM, 'demo-owner', `${at}/restore`, { body: { bundle, reason: 'they are back' } });
  await ok(PLATFORM, 'demo-owner-2', `/platform/changes/${change.id}/decision`, { body: { approve: true } });
  assert.equal((await ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/apply`, { body: {} })).status, 409);
  assert.equal((await ok(PLATFORM, 'demo-owner', `/platform/changes/${change.id}`)).change.status, 'failed');
  assert.equal((await ok(PLATFORM, 'demo-owner', at)).tenant.status, 'provisioning');
  assert.equal((await world.call(SHOP, '/v1/disclosure', { body: {} })).status, 404);
  await identity('demo-clinic', { change: 'remove-issuer', issuer: issuer.issuer });
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/restore`, { bundle });
  assert.equal((await ok(PLATFORM, 'demo-owner', `${at}/export`, { body: {} })).bundle.manifest.content, bundle.manifest['content']);
});
