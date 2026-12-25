/** The configuration of a tenant as a signed bundle: that it brings a tenant back, that nothing passes in it that would not pass alone, and that nothing else than what was exported is taken. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { platformScope, tenantScope, type JsonObject, type TenantId } from '@ameen/kernel';
import { PLATFORM, adminWorld, type AdminWorld } from './admin-helpers.js';
import { ROOT } from './server-helpers.js';

const SHOP = 'demo-shop';
const QUIET = 16 * 60_000;
const CONNECTION = JSON.parse(readFileSync(join(ROOT, 'packs/generic/connections/shop-system.json'), 'utf8')) as { operations: JsonObject; bindings: JsonObject[] };
const RULES = JSON.parse(readFileSync(join(ROOT, 'packs/generic/rules.json'), 'utf8')) as JsonObject;
type Bundle = JsonObject & { readonly manifest: JsonObject; readonly content: Record<string, any>; readonly signature: JsonObject };

/** Something in every part of the configuration, made by the people whose task it is. */
async function furnish({ ok, twoPeople }: AdminWorld): Promise<void> {
  const change = (maker: string, checker: string, path: string, body: JsonObject): Promise<unknown> => twoPeople(SHOP, maker, checker, path, body);
  const put = (who: string, path: string, body: JsonObject): Promise<unknown> => ok(SHOP, who, path, { method: 'PUT', body });
  await put('demo-admin', '/tenant/web', { settings: { origins: ['https://www.demo-shop.example'], timeZone: 'Asia/Riyadh', limits: { customerRequestsPerMinute: 50 } } });
  await put('demo-admin', '/roles', { kind: 'staff', subject: 'colleague', roles: ['auditor', 'operations'] });
  await put('demo-admin', '/roles', { kind: 'staff', subject: 'former-colleague', disabled: true });
  await put('demo-admin', '/agents', { id: 'partner', displayName: 'Partner', scopes: ['action:orders.*'] });
  await put('demo-security', '/exchanges', { audience: 'orders', exchanger: 'token-service', settings: { service: 'main' } });
  await change('demo-engineer', 'demo-risk', '/connectors/changes', { connector: { id: 'shop-system', kind: 'rest', displayName: 'Shop', region: 'local', location: 'https://93.184.215.14/api', readOnly: false, enabled: true, credentialRef: 'env:demo-shop_KEY', settings: { operations: CONNECTION.operations } } });
  for (const actionId of ['orders.track_order', 'orders.cancel_order']) {
    const { operation, argumentMapping, resultMapping } = CONNECTION.bindings.find((one) => one['actionId'] === actionId) as JsonObject;
    await change('demo-engineer', 'demo-risk', '/bindings/changes', { binding: { actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: 'shop-system', operation }, argumentMapping, resultMapping, approval: { state: 'pending' }, secrets: {} } as unknown as JsonObject });
  }
  await ok(SHOP, 'demo-engineer', '/bindings/revoke', { body: { id: 'orders.cancel_order' } });
  await change('demo-business', 'demo-risk', '/overlays/changes', { overlay: { format: 1, pack: 'generic', packVersion: '1.0.0', actions: { disable: ['orders.get_invoice'] } } });
  await ok(SHOP, 'demo-risk', '/policies', { body: { content: { ...RULES, version: 'own-1' } } });
  await change('demo-risk', 'demo-admin', '/policies/own-1/changes', {});
  await ok(SHOP, 'demo-privacy', '/consent/versions', { body: { purpose: 'marketing', version: 'v1', texts: { en: 'May we write to you?' } } });
  await change('demo-privacy', 'demo-risk', '/consent/changes', { purpose: 'marketing', version: 'v1' });
  await change('demo-privacy', 'demo-risk', '/retention/changes', { rules: { ledger: 2000 } });
  await put('demo-engineer', '/models', { settings: { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 200 }, reason: 'shorter answers' });
}

const SETTINGS = { tenantSecretPrefixes: { env: '{tenant}_' }, tokenServices: { main: { tokenEndpoint: 'https://93.184.215.14/token', clientId: 'ameen', audiences: ['orders'] } } };
const reply = { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"orders":[{"order":"DS-90001","state":"packed"}]}') };

test('export, wipe, import: the tenant is the same in everything that can be configured, and serves its customers again', async (t) => {
  let ahead = 0;
  const world = await adminWorld(t, { settings: SETTINGS, server: { clock: { now: () => Date.now() + ahead }, transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' } } });
  const { ok, ask, twoPeople } = world;
  const { store, identity, mode } = world.server.modules;
  const scope = tenantScope(SHOP);
  await furnish(world);
  const customer = world.token(SHOP, 'cust-1');
  await world.say(SHOP, await world.session(SHOP, customer), 'track my order DS-90001, I live at 5 Secret Street', { token: customer });
  const issued = await ok(SHOP, 'demo-security', '/keys', { body: { name: 'website', roles: ['service'] } });

  const { bundle } = (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}/export`, { body: {} })) as { bundle: Bundle };
  for (const [part, value] of Object.entries(bundle.content)) assert.ok(Object.keys(value as object).length > 0, `nothing to compare in ${part}`);
  const text = JSON.stringify(bundle);
  for (const secret of ['very-secret-value', issued.secret, issued.key.id, 'cust-1', 'Secret Street', 'DS-90001']) assert.equal(text.includes(secret), false, secret);

  // Nothing of it is erased while it is served, nor right after, nor by one person.
  const version = async (): Promise<number> => (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`)).version;
  const erase = async (): Promise<number> => (await ask(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}/erase`, { body: { version: await version(), reason: 'the tenant leaves' } })).status;
  assert.equal(await erase(), 409);
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...record } = (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`)).tenant;
  await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: { ...record, status: 'suspended' }, version: await version() } });
  assert.equal(await erase(), 409, 'its work may still be under way');
  ahead += QUIET;
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${SHOP}/erase`, { version: await version() });
  assert.equal(await store.platform.tenants.get(platformScope(), SHOP as TenantId), undefined);
  assert.equal((await ask(SHOP, 'demo-admin', '/me')).status, 404, 'its host leads nowhere');
  assert.equal((await ask(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`)).status, 404);

  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${SHOP}/restore`, { bundle });
  const back = await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`);
  assert.equal(back.tenant.status, 'suspended', 'complete, and not in service before somebody says so');
  await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: record, version: back.version } });
  const again = (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}/export`, { body: {} })) as { bundle: Bundle };
  assert.deepEqual(again.bundle.content, bundle.content);
  assert.equal(again.bundle.manifest['content'], bundle.manifest['content']);

  // A customer, the tenant's own system, the staff and their roles are there again. What is not in a bundle is not.
  await mode.refresh();
  const session = await world.session(SHOP, customer);
  assert.match((await world.say(SHOP, session, 'track my order DS-90001', { token: customer })).json.text, /packed/);
  assert.equal((await ok(SHOP, 'demo-risk', '/policies')).active.version, 'own-1');
  assert.equal((await ok(SHOP, 'demo-admin', '/keys')).items.length, 0);
  assert.equal((await identity.roles.assignment(scope, { kind: 'staff', id: 'former-colleague' }))?.status, 'disabled');
  assert.equal((await ok(SHOP, 'demo-auditor', '/audit/verify', { body: {} })).verification.ok, true);
  const platform = (await ok(PLATFORM, 'demo-platform-auditor', '/platform/audit?limit=100')).items.map(({ body }: any) => body.type);
  for (const type of ['platform.tenant.exported', 'platform.tenant.erasing', 'platform.tenant.erased', 'platform.tenant.restoring', 'platform.tenant.restored']) assert.ok(platform.includes(type), type);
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
  assert.equal((await ask(SHOP, 'demo-admin', '/bundle/compare', { body: { digest: 'x'.repeat(600_000) } })).status, 413);
  assert.equal((await ok(SHOP, 'demo-admin', '/roles')).items.some((one: any) => one.subject.id === 'mallory'), false);
});

test('a bundle is no way around the approval of what is in it: roles, issuers and the rest need whoever they need alone, on both sides', async (t) => {
  const world = await adminWorld(t, { settings: SETTINGS });
  const { ok, ask } = world;
  const take = async (): Promise<string> => (await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle: (await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} })).bundle } })).digest;
  const plain = await take();
  await ok(SHOP, 'demo-admin', '/roles', { method: 'PUT', body: { kind: 'staff', subject: 'demo-engineer', roles: ['tenant_admin'] } });
  const withRole = await take();
  await ok(SHOP, 'demo-admin', '/roles', { method: 'PUT', body: { kind: 'staff', subject: 'demo-engineer', roles: [] } });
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
  await ok(SHOP, 'demo-admin', '/tenant/access', { method: 'PUT', body: { anonymousCustomers: false } });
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
