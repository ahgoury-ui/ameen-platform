/** What the operator's people do at the platform's own host: only in pairs where it cannot be undone, and always on the platform's own record. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformScope, tenantScope, type JsonObject } from '@ameen/kernel';
import { LEDGER_STREAM } from '@ameen/trust';
import { PLATFORM, adminWorld } from './admin-helpers.js';

const SHOP = 'demo-shop';
const RECORD = { displayName: 'New shop', mode: 'demo', status: 'provisioning', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L2', defaultLocale: 'en', locales: ['en'], packIds: ['generic@1.0.0'], privacy: { anonymiseModelInput: true } };

test('a new tenant: made by one, given its host and its staff by two, and then run by its own people alone', async (t) => {
  const world = await adminWorld(t);
  const { ok, ask, twoPeople, staff } = world;
  const at = '/platform/tenants/new-shop';
  const put = (body: JsonObject): Promise<{ readonly status: number }> => ask(PLATFORM, 'demo-owner', at, { method: 'PUT', body });
  for (const [what, wrong] of Object.entries({
    'in service at once': { status: 'active' }, 'a pack that is not loaded': { packIds: ['no-such'] }, 'a version that is not loaded': { packIds: ['generic@9.9.9'] }, 'one pack twice': { packIds: ['generic', 'generic@1.0.0'] },
    'a language that is not among them': { defaultLocale: 'fr' }, 'no name': { displayName: ' ' }, 'a field nobody knows': { extra: 1 }, 'a state of the platform\'s own': { status: 'deleted' }, 'no such level': { autonomyCeiling: 'L9' }, 'no residency': { residency: {} },
  })) assert.equal((await put({ tenant: { ...RECORD, ...wrong } as JsonObject, version: 0 })).status, 400, what);
  for (const id of [PLATFORM, 'Not-An-Id']) assert.notEqual((await ask(PLATFORM, 'demo-owner', `/platform/tenants/${id}`, { method: 'PUT', body: { tenant: RECORD, version: 0 } })).status, 200, id);
  assert.equal((await ask(PLATFORM, 'demo-operator', at, { method: 'PUT', body: { tenant: RECORD, version: 0 } })).status, 403);
  const made = await ok(PLATFORM, 'demo-owner', at, { method: 'PUT', body: { tenant: RECORD, version: 0 } });

  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/identity`, { change: 'assign-host', host: 'new-shop.localhost' });
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/identity`, { change: 'set-issuer', config: staff.issuer('new-shop') as unknown as JsonObject });
  assert.equal((await ask('new-shop', 'demo-admin', '/me')).status, 404, 'not in service yet');
  await ok(PLATFORM, 'demo-owner', at, { method: 'PUT', body: { tenant: { ...RECORD, status: 'active' }, version: made.version } });
  // Its own people take over: the first rule set needs one of them, and every later one two.
  const { ruleSet } = await ok('new-shop', 'demo-risk', '/policies', { body: { content: { schema: 1, version: 'first', defaultEffect: 'deny', rules: [{ id: 'all', when: { field: 'action.id', op: 'starts_with', value: 'orders.' }, effect: 'allow' }] } } });
  assert.equal((await ok('new-shop', 'demo-risk', `/policies/${ruleSet.version}/first`, { body: {} })).active.version, 'first');
  assert.equal((await ask('new-shop', 'demo-risk', `/policies/${ruleSet.version}/first`, { body: {} })).status, 409);
  await ok('new-shop', 'demo-admin', '/tenant/access', { method: 'PUT', body: { anonymousCustomers: true } });
  assert.equal((await world.call('new-shop', '/v1/disclosure', { body: {} })).status, 200);
  // What two of the operator's decided is on the platform's record; the tenant's own record has what became of it.
  assert.ok((await world.ledger('new-shop')).some(({ type }) => type.startsWith('identity.issuer')));
  assert.equal((await ok(PLATFORM, 'demo-platform-auditor', '/platform/audit/verify', { body: {} })).verification.ok, true);
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/identity`, { change: 'release-host', host: 'new-shop.localhost' });
  assert.equal((await ask('new-shop', 'demo-admin', '/me')).status, 404);
});

test('a damaged ledger: one person of the operator\'s sees the damage, two let it go on, and the damage stays on show', async (t) => {
  const world = await adminWorld(t);
  const { ok, ask } = world;
  const { store } = world.server.modules;
  const at = `/platform/tenants/${SHOP}/ledger`;
  assert.equal((await ask(PLATFORM, 'demo-owner', `${at}/recovery`, { body: { state: { alg: 'sha-256', value: 'x' }, reason: 'nothing is wrong' } })).status, 409);
  await store.storage.events.trim(tenantScope(SHOP), LEDGER_STREAM, 4);
  const { damage } = await ok(PLATFORM, 'demo-platform-auditor', at);
  assert.equal(damage.damaged, true);
  const { change } = await ok(PLATFORM, 'demo-owner', `${at}/recovery`, { body: { state: damage.state, reason: 'a disk fault' } });
  assert.equal((await ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/decision`, { body: { approve: true } })).status, 403);
  assert.equal((await ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/apply`, { body: {} })).status, 409);
  assert.equal((await ask(PLATFORM, 'demo-operator', `/platform/changes/${change.id}/decision`, { body: { approve: true } })).status, 403);
  // An answer to other damage than there is does not pass either.
  assert.equal((await ask(PLATFORM, 'demo-owner-2', `${at}/recovery`, { body: { state: { ...damage.state, value: `A${damage.state.value.slice(1)}` }, reason: 'something else' } })).status, 409);
  await world.decide(PLATFORM, 'demo-owner', 'demo-owner-2', change.id);
  const { verification } = await ok(SHOP, 'demo-auditor', '/audit/verify', { body: {} });
  assert.equal(verification.ok, true);
  assert.ok(verification.accepted.length > 0, 'and the tenant\'s auditor sees what was accepted');
  await ok(SHOP, 'demo-operations', '/switches', { method: 'PUT', body: { mode: 'safe', reason: 'it takes records again' } });
  const { items } = await ok(PLATFORM, 'demo-platform-auditor', '/platform/audit?limit=50');
  assert.deepEqual(items.find(({ body }: any) => body.type === 'platform.ledger.recovering').body.data.approvedBy, ['platform:demo-owner', 'platform:demo-owner-2']);
});

test('a version of a pack is not given to a tenant whose own adaptation does not fit it, and the operator sees that before', async (t) => {
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-hotel'] });
  const { ok, ask } = world;
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/overlays/changes', { overlay: { format: 1, pack: 'generic', packVersion: '1.0.0', actions: { disable: ['orders.track_order'] } } });
  const { items } = await ok(PLATFORM, 'demo-operator', '/platform/releases?limit=100');
  assert.deepEqual(items.map((one: any) => [one.tenantId, one.overlays.map((fit: any) => fit.packId ?? fit.pack)]).sort(), [['demo-hotel', []], ['demo-shop', ['generic']]]);
  const { tenant: { id: _id, createdAt: _c, updatedAt: _u, ...record }, version } = await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`);
  // It fits what is loaded, so pinning it is taken.
  await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: { ...record, packIds: ['generic@1.0.0'] }, version } });
  assert.equal((await ok(SHOP, 'demo-business', '/packs')).items[0].version, '1.0.0');
  assert.equal((await ask(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: { ...record, packIds: ['generic@2.0.0'] }, version: version + 1 } })).status, 400);
});

test('the operator\'s kill switch reaches every tenant; one of the operator\'s own acts inside a tenant only with a token for it', async (t) => {
  const world = await adminWorld(t);
  const { ok } = world;
  await ok(PLATFORM, 'demo-owner', '/platform/switches', { method: 'PUT', body: { mode: 'stopped', reason: 'an outage of the model' } });
  const session = await world.session(SHOP);
  assert.notEqual((await world.say(SHOP, session, 'what time do you open')).json.status, 'answered');
  assert.equal((await ok(SHOP, 'demo-auditor', '/me')).id, 'demo-auditor', 'the console still answers');
  await ok(PLATFORM, 'demo-owner', '/platform/switches', { method: 'PUT', body: { mode: 'normal', reason: 'over' } });
  const { send } = await import('../lib/http-client.mjs');
  const inside = await send(world.server.address, `${SHOP}.localhost`, '/admin/api/me', { token: world.staff.tokenInside(SHOP, 'demo-operator') });
  assert.deepEqual([inside.status, inside.json.id, inside.json.roles], [200, 'platform:demo-operator', ['platform:operator']]);
  assert.equal((await send(world.server.address, `${SHOP}.localhost`, '/admin/api/audit', { token: world.staff.tokenInside(SHOP, 'demo-operator') })).status, 403);
  assert.equal((await world.server.modules.trust.ledger.verify(platformScope())).ok, true);
});
