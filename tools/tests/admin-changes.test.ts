/** Every kind of change that needs a second person: who may ask for it, decide on it, carry it out, and see what it is about. Written down by hand in admin-access.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARCHIVE_KIND } from '@ameen/control-plane';
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, ROLES } from '@ameen/identity';
import { ErrorCodes, platformScope, tenantScope, withTenant, type JsonObject, type Tenant, type TenantScope } from '@ameen/kernel';
import type { ChangeRequest } from '@ameen/policy';
import { LEDGER_STREAM } from '@ameen/trust';
import { partsOf } from '../../packages/control-plane/src/bundle/parts.js';
import { demoStaff } from '../lib/demo.mjs';
import { PLATFORM_STAFF, TENANT_STAFF } from '../lib/demo-staff.mjs';
import { ACCESS, CHANGES, LETTERS, PARTS, type ChangeAccess } from './admin-access.js';
import { contentOf } from '../lib/connect-journey.mjs';
import { PLATFORM, QUEUES, adminWorld, type AdminWorld } from './admin-helpers.js';
import { checkedModel, modelWorld } from './model-routes.js';
import { QUIET, SETTINGS, SHOP, askNext, furnish, reply, type Bundle } from './admin-tenant.js';
import { SIGN_UP_HOST, TRIALS, TRIAL_PLAN } from './trial-kit.js';
import { PLAN, addPlan, monthOf, toNextMonth } from './usage-kit.js';

type Level = 'tenant' | 'platform';
type Payloads = Readonly<Record<string, JsonObject>>;
const lettersOf = (level: Level): Readonly<Record<string, string>> => LETTERS[level];
const WORLD = { settings: SETTINGS, server: { transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' } } };
const OWN_SYSTEMS = { issuer: 'https://systems.demo-shop.example', audiences: ['shop'], algorithms: ['EdDSA'], jwksUri: 'https://systems.demo-shop.example/keys', subjectKind: 'service' };

test('every kind of change is written down, and whoever may ask for or approve one can see it and reaches the endpoint', async (t) => {
  const { server: { modules } } = await adminWorld(t);
  assert.deepEqual([...modules.policy.approvals.kinds()].sort(), Object.values(CHANGES).flatMap((kinds) => Object.keys(kinds)).sort());
  for (const [level, prefix] of [['tenant', ''], ['platform', '/platform']] as const) for (const [kind, { propose, approve, apply, see }] of Object.entries(CHANGES[level])) {
    for (const letter of propose + approve + apply) assert.ok(see.includes(letter), `${kind}: ${letter} does not see it`);
    for (const letter of approve) assert.ok(ACCESS[`POST ${prefix}/changes/:id/decision`]?.[0].includes(letter), `${kind}: ${letter} cannot decide`);
    for (const letter of apply) assert.ok(ACCESS[`POST ${prefix}/changes/:id/apply`]?.[0].includes(letter), `${kind}: ${letter} cannot apply`);
  }
  // Also in a bundle nobody approves a part that they may not read.
  const parts = partsOf({ ...modules, storage: modules.store.storage } as never);
  assert.deepEqual(parts.map(({ name }) => name).sort(), Object.keys(PARTS).sort());
  for (const { name, maker, checker, reader } of parts) for (const [role, { permissions, level }] of Object.entries(ROLES)) {
    if (level === 'tenant') assert.ok(permissions.includes(reader) || (!permissions.includes(maker) && !permissions.includes(checker)), `${role} may change or approve ${name} unseen`);
  }
});

/** Tries one kind with each role: at the approvals themselves, which decide, and over the API, which shows. */
async function tried(world: AdminWorld, tenant: Tenant | undefined, scope: TenantScope, kind: string, payload: JsonObject, expected: ChangeAccess): Promise<void> {
  const { approvals } = world.server.modules.policy;
  const level = tenant ? 'tenant' : 'platform';
  const where = tenant ? SHOP : PLATFORM;
  const inScope = <T>(work: () => Promise<T>): Promise<T> => tenant ? withTenant(tenant, work) : work();
  const who = (id: string, role: string) => demoStaff(id, where, [role]);
  const top = level === 'tenant' ? 'tenant_admin' : 'platform:owner';
  // What no role of a tenant may ask for is asked for by the operator, inside the tenant.
  const maker = who('the-maker', expected.propose === '' ? 'platform:owner' : top);
  const asked = (by = maker): Promise<ChangeRequest> => inScope(() => approvals.submit(scope, { kind, payload, reason: 'for the table', maker: by }));
  const outcome = (work: () => Promise<unknown>): Promise<string> => inScope(work).then(() => 'done', ({ code }: { code: string }) => code);
  const change = await asked();
  const prefix = level === 'tenant' ? '' : '/platform';
  for (const { id, role } of level === 'tenant' ? TENANT_STAFF : PLATFORM_STAFF) {
    const letter = lettersOf(level)[role] as string;
    const by = who(id, role);
    const said = `${kind}: ${role}`;
    assert.equal(await outcome(() => asked(by)), expected.propose.includes(letter) ? 'done' : ErrorCodes.FORBIDDEN, `${said} asks for it`);
    // Not approved yet: whoever may carry it out is told that, and nothing happens.
    assert.equal(await outcome(() => approvals.apply(scope, change.id, { by })), expected.apply.includes(letter) ? ErrorCodes.CONFLICT : ErrorCodes.FORBIDDEN, `${said} carries it out`);
    const own = await asked();
    assert.equal(await outcome(() => approvals.decide(scope, own.id, { checker: by, approve: true })), expected.approve.includes(letter) ? 'done' : ErrorCodes.FORBIDDEN, `${said} approves it`);

    const sees = expected.see.includes(letter);
    if (!ACCESS[`GET ${prefix}/changes`]?.[0].includes(letter)) {
      assert.equal(sees, false, said);
      for (const path of [`${prefix}/changes`, `${prefix}/changes/${change.id}`]) assert.equal((await world.ask(where, id, path)).status, 403, `${said} is told of no change`);
      continue;
    }
    const one = await world.ok(where, id, `${prefix}/changes/${change.id}`);
    const listed = (await world.ok(where, id, `${prefix}/changes?limit=100`)).items.find((item: ChangeRequest) => item.id === change.id);
    assert.deepEqual(listed, one.change, said);
    assert.equal(one.change.kind, kind, `${said} sees that there is one`);
    if (sees) {
      assert.deepEqual([one.change.payload, one.change.subject, one.change.concealed], [change.payload, change.subject, undefined], said);
      assert.ok(one.content !== undefined, `${said} sees what it would do`);
    } else {
      assert.deepEqual([one.content, one.change.concealed, one.change.payload, one.change.subject, one.change.payloadDigest], [undefined, true, undefined, undefined, undefined], `${said} sees that there is one, and not what`);
    }
  }
}

test('each role asks for, approves, carries out and sees exactly the changes of a tenant that are written down for it', async (t) => {
  const world = await adminWorld(t, WORLD);
  const { ok, server: { modules: { identity, policy, store } } } = world;
  await furnish(world);
  const scope = tenantScope(SHOP);
  const { change: models } = await ok(SHOP, 'demo-engineer', '/models', { method: 'PUT', body: { ...(await world.overSeen(SHOP, 'demo-engineer', '/models', {})), settings: { allowedRoutes: '*', budgets: 'unlimited' }, reason: 'longer answers' } });
  const { change: exported } = await ok(SHOP, 'demo-security', '/security-export/changes', { body: { url: 'https://93.184.215.14/events', credentialRef: 'env:demo-shop_KEY', version: 0, reason: 'to our own watch' } });
  const { change: queued } = await ok(SHOP, 'demo-admin', '/handoff/changes', { body: { settings: QUEUES, version: 0, reason: 'people answer' } });
  const { change: channel } = await ok(SHOP, 'demo-admin', '/whatsapp/changes', { body: { numberId: '1', appSecretRef: 'env:demo-shop_A', webhookWordRef: 'env:demo-shop_B', accessTokenRef: 'env:demo-shop_C', version: 0, reason: 'customers write there' } });
  const { change: called } = await ok(SHOP, 'demo-admin', '/calls/changes', { body: { number: '97145550100', signatureSecretRef: 'env:demo-shop_A', minutesPerDay: 60, version: 0, reason: 'customers call' } });
  const { change: voice } = await ok(SHOP, 'demo-admin', '/voice/changes', { body: { provider: 'offline', minutesPerDay: 60, version: 0, reason: 'customers speak' } });
  const { bundle } = await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} });
  const { digest } = await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle } });
  const { change: imported } = await ok(SHOP, 'demo-admin', '/bundle/changes', { body: { digest, reason: 'the same again' } });
  const { tenant } = (await store.platform.tenants.get(platformScope(), scope.tenantId)) as { tenant: Tenant };
  // The rules were replaced since the tenant's own system was connected: the same draft again, and another name for the assistant.
  const at = `/connect/drafts/${(await ok(SHOP, 'demo-admin', '/connect/drafts')).items.find(({ title }: any) => title === 'Deliveries').id}`;
  const { draft, version } = await ok(SHOP, 'demo-admin', at);
  const renamed = await ok(SHOP, 'demo-admin', at, { method: 'PUT', body: { version, content: { ...contentOf(draft), brand: { name: 'Nova' } } } });
  const { change: connected } = await ok(SHOP, 'demo-admin', `${at}/changes`, { body: { version: renamed.version, reason: 'the same again' } });
  // Applied, a change of these cannot be asked for again as it was: it would replace itself.
  const next = new Map((await askNext(world)).map((change: any) => [change.kind, change.payload]));
  await withTenant(tenant, async () => {
    const payloads: Record<string, JsonObject> = {
      [ISSUER_CHANGE]: await identity.changes.issuer(scope, { config: OWN_SYSTEMS }), [HOST_CHANGE]: await identity.changes.host(scope, { action: 'bind', host: 'pay.demo-shop.example' }),
      [HOST_ASSIGN]: await identity.changes.host(scope, { action: 'assign', host: 'pay.demo-shop.example' }), [models.kind]: models.payload, [exported.kind]: exported.payload, [imported.kind]: imported.payload, [queued.kind]: queued.payload, [channel.kind]: channel.payload, [voice.kind]: voice.payload, [called.kind]: called.payload, [ARCHIVE_KIND]: { holds: 'everything' },
    };
    for (const { kind, payload } of (await policy.approvals.list(scope, { status: 'applied', limit: 100 })).items) payloads[kind] = kind === connected.kind ? connected.payload : (next.get(kind) ?? payload);
    assert.deepEqual(Object.keys(payloads).sort(), Object.keys(CHANGES.tenant).sort());
    for (const [kind, payload] of Object.entries(payloads)) await tried(world, tenant, scope, kind, payload, CHANGES.tenant[kind] as ChangeAccess);
  });
});

test('each role of the operator asks for, approves, carries out and sees exactly the changes of the platform that are written down for it', async (t) => {
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const { config, fetcher } = modelWorld(t);
  const signUp = { host: SIGN_UP_HOST, trials: TRIALS, packs: ['generic'], mail: { directory: 'no-letter-is-written' } };
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-hotel', 'demo-bank', 'demo-clinic'], claims, config, settings: { signUp }, server: { clock: { now }, fetcher } });
  const { ok, twoPeople, server: { modules: { store } } } = world;
  const ask = async (path: string, body: JsonObject): Promise<ChangeRequest> => (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${path}`, { body: { reason: 'for the table', ...body } })).change;
  const suspend = async (id: string): Promise<number> => {
    const { tenant: { id: _id, createdAt: _c, updatedAt: _u, ...record }, version } = await ok(PLATFORM, 'demo-owner', `/platform/tenants/${id}`);
    return (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${id}`, { method: 'PUT', body: { tenant: { ...record, status: 'suspended' }, version } })).version;
  };
  const { bundle } = (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}/export`, { body: {} })) as { bundle: Bundle };
  await ok('demo-clinic', 'demo-operations', '/switches', { method: 'PUT', body: { mode: 'safe', reason: 'a record' } });
  const [shop, bank] = [await suspend(SHOP), await suspend('demo-bank')];
  ahead += QUIET;
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${SHOP}/erase`, { version: shop });
  await store.storage.events.trim(tenantScope('demo-clinic'), LEDGER_STREAM, 2);
  const version = await addPlan(world, PLAN);
  const forTrials = await addPlan(world, TRIAL_PLAN);
  const payloads: Payloads = Object.fromEntries((await Promise.all([
    ask('demo-hotel/plan', { plan: 'harbour', version, from: monthOf(now() + toNextMonth(now())) }), ok(PLATFORM, 'demo-owner', '/platform/plans', { body: { plan: PLAN, reason: 'for the table' } }).then(({ change }) => change),
    ok(PLATFORM, 'demo-owner', '/platform/trials/sign-up', { body: { plan: TRIAL_PLAN['id'] as string, version: forTrials, reason: 'for the table' } }).then(({ change }) => change),
    ask('demo-hotel/identity', { change: 'set-issuer', config: OWN_SYSTEMS }), ask('demo-bank/erase', { version: bank }), ask(`${SHOP}/restore`, { bundle }),
    checkedModel(world.server.modules.modelLife).then(async (id) => (await ok(PLATFORM, 'demo-owner', `/platform/models/${id}/advance`, { body: { to: 'shadow', reason: 'for the table' } })).change),
    ok(PLATFORM, 'demo-owner', '/platform/tenants/demo-clinic/ledger').then(({ damage }) => ask('demo-clinic/ledger/recovery', { state: damage.state })),
  ])).map(({ kind, payload }) => [kind, payload]));
  assert.deepEqual(Object.keys(payloads).sort(), Object.keys(CHANGES.platform).sort());
  const scope = tenantScope(PLATFORM);
  for (const [kind, payload] of Object.entries(payloads)) await tried(world, undefined, scope, kind, payload, CHANGES.platform[kind] as ChangeAccess);
});

test('of a bundle each role sees the parts it can read by themselves, and that the others differ', async (t) => {
  const world = await adminWorld(t, WORLD);
  const { ok, ask } = world;
  const { bundle: before } = await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} });
  await furnish(world);
  for (const body of [{ change: 'assign-host', host: 'pay.demo-shop.example' }, { change: 'set-issuer', config: OWN_SYSTEMS }]) await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${SHOP}/identity`, body);
  const { digest } = await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle: before } });
  const { change } = await ok(SHOP, 'demo-admin', '/bundle/changes', { body: { digest, reason: 'back to the start' } });
  for (const { id, role } of TENANT_STAFF) {
    const letter = lettersOf('tenant')[role] as string;
    if (!ACCESS['GET /changes/:id']?.[0].includes(letter)) {
      assert.equal((await ask(SHOP, id, `/changes/${change.id}`)).status, 403, role);
      continue;
    }
    const views = [(await ok(SHOP, id, `/changes/${change.id}`)).content.parts];
    if (ACCESS['POST /bundle/compare']?.[0].includes(letter)) views.push((await ok(SHOP, id, '/bundle/compare', { body: { digest } })).items);
    for (const parts of views) assert.deepEqual(Object.fromEntries(parts.map((part: any) => [part.part, 'wanted' in part || 'current' in part])), Object.fromEntries(Object.entries(PARTS).map(([name, see]) => [name, see.includes(letter)])), role);
  }
  // An agent needs no second person alone. In a bundle it needs one who may read who the agents are.
  const { bundle: now } = await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} });
  const { digest: same } = await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle: now } });
  await world.put(SHOP, 'demo-engineer', '/agents', { id: 'another', displayName: 'Another', scopes: [] });
  const asked = await ok(SHOP, 'demo-admin', '/bundle/changes', { body: { digest: same, reason: 'without the new one' } });
  const decide = async (who: string): Promise<number> => (await ask(SHOP, who, `/changes/${asked.change.id}/decision`, { body: { approve: true } })).status;
  assert.deepEqual([await decide('demo-risk'), await decide('demo-security')], [403, 200]);
});
