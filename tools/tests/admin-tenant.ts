/** A tenant with something in every part of its configuration, and its way out and back: for the memory store and for PostgreSQL. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { platformScope, tenantScope, type JsonObject, type TenantId } from '@ameen/kernel';
import { journeys, contentOf } from '../lib/connect-journey.mjs';
import { deliveriesDocument } from '../lib/demo-systems.mjs';
import { PLATFORM, type AdminWorld } from './admin-helpers.js';
import { ROOT } from './server-helpers.js';

export const SHOP = 'demo-shop';
export const QUIET = 16 * 60_000;
const CONNECTION = JSON.parse(readFileSync(join(ROOT, 'packs/generic/connections/shop-system.json'), 'utf8')) as { operations: JsonObject; bindings: JsonObject[] };
const RULES = JSON.parse(readFileSync(join(ROOT, 'packs/generic/rules.json'), 'utf8')) as JsonObject;
export type Bundle = JsonObject & { readonly manifest: JsonObject; readonly content: Record<string, any>; readonly signature: JsonObject };

export const DRAFT = 'A draft for the staff alone';

/** A system of the tenant's own, connected with the wizard, and a draft that nobody finished. */
async function connectOwn({ ok, twoPeople }: AdminWorld): Promise<void> {
  const admin = (path: string, body: JsonObject, method = 'POST'): Promise<any> => ok(SHOP, 'demo-admin', path, { method, body });
  await admin('/connect/drafts', { title: DRAFT, pack: 'generic' });
  const { openapi: { connection, settle } } = journeys('https://93.184.215.14');
  const { draft: { id }, version } = await admin('/connect/drafts', { title: 'Deliveries', pack: 'generic' });
  const at = `/connect/drafts/${id}`;
  const { draft, version: read } = await admin(`${at}/source`, { version, document: JSON.stringify(deliveriesDocument('https://93.184.215.14/deliveries')) });
  settle(draft.choices);
  for (const name of ['listDeliveries', 'moveDelivery']) Object.assign(draft.choices[name], { use: true, reviewed: true });
  const { version: ready, problems } = await admin(at, { version: read, content: { ...contentOf(draft), connection: connection as JsonObject, brand: { name: 'Mira' }, notices: { en: 'We keep this for 30 days.' } } }, 'PUT');
  assert.deepEqual(problems, []);
  await twoPeople(SHOP, 'demo-admin', 'demo-admin-2', `${at}/changes`, { version: ready });
}

export const RETURNS = { source: 'returns', title: 'Returns', name: 'returns.md', content: '# Returns\n\nUnused goods are taken back within 21 days.', labels: [] };
const ANSWER = { answer: 'gift-wrap', questions: ['Do you wrap gifts?'], text: 'Yes. Wrapping a gift is free.', sources: ['returns'] };

/** A source and an approved answer that rests on it. */
async function know({ ok, twoPeople }: AdminWorld): Promise<void> {
  await ok(SHOP, 'demo-business', '/knowledge/sources', { body: RETURNS });
  await twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/sources/returns/changes', {});
  await twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/answers/changes', ANSWER);
}

/** The next of each, asked for and not decided. */
export async function askNext({ ok }: AdminWorld): Promise<JsonObject[]> {
  await ok(SHOP, 'demo-business', '/knowledge/sources', { body: { ...RETURNS, content: `${RETURNS.content} Bring the receipt.`, replace: true } });
  const source = await ok(SHOP, 'demo-business', '/knowledge/sources/returns/changes', { body: { reason: 'the receipt' } });
  const answer = await ok(SHOP, 'demo-business', '/knowledge/answers/changes', { body: { ...ANSWER, text: 'Yes, and it is free.', reason: 'shorter' } });
  return [source.change, answer.change];
}

/** Something in every part of the configuration, made by the people whose task it is. */
export async function furnish(world: AdminWorld): Promise<void> {
  const { ok, put: replace, twoPeople } = world;
  const change = (maker: string, checker: string, path: string, body: JsonObject): Promise<unknown> => twoPeople(SHOP, maker, checker, path, body);
  const put = (who: string, path: string, body: JsonObject): Promise<unknown> => replace(SHOP, who, path, body);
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
  await know(world);
  await connectOwn(world);
  await ok(SHOP, 'demo-risk', '/policies', { body: { content: { ...RULES, version: 'own-1' } } });
  await change('demo-risk', 'demo-admin', '/policies/own-1/changes', {});
  await ok(SHOP, 'demo-privacy', '/consent/versions', { body: { purpose: 'marketing', version: 'v1', texts: { en: 'May we write to you?' } } });
  await change('demo-privacy', 'demo-risk', '/consent/changes', { purpose: 'marketing', version: 'v1' });
  await change('demo-privacy', 'demo-risk', '/retention/changes', { rules: { ledger: 2000 } });
  await put('demo-engineer', '/models', { settings: { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 200 }, reason: 'shorter answers' });
}

export const SETTINGS = { tenantSecretPrefixes: { env: '{tenant}_' }, tokenServices: { main: { tokenEndpoint: 'https://93.184.215.14/token', clientId: 'ameen', audiences: ['orders'] } } };
export const reply = { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"orders":[{"order":"DS-90001","state":"packed"}]}') };

/** Exports the tenant, erases it, restores it and compares. `wait` moves the server's clock; `wiped` looks at the store right after the erasure. */
export async function outAndBack(world: AdminWorld, wait: (ms: number) => void, wiped: () => Promise<void> = async () => undefined): Promise<void> {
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
  for (const secret of ['very-secret-value', issued.secret, issued.key.id, 'cust-1', 'Secret Street', 'DS-90001', DRAFT]) assert.equal(text.includes(secret), false, secret);

  // Nothing of it is erased while it is served, nor right after, nor by one person.
  const version = async (): Promise<number> => (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`)).version;
  const erase = async (): Promise<number> => (await ask(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}/erase`, { body: { version: await version(), reason: 'the tenant leaves' } })).status;
  assert.equal(await erase(), 409);
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...record } = (await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`)).tenant;
  await ok(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: { ...record, status: 'suspended' }, version: await version() } });
  assert.equal(await erase(), 409, 'its work may still be under way');
  wait(QUIET);
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${SHOP}/erase`, { version: await version() });
  assert.equal(await store.platform.tenants.get(platformScope(), SHOP as TenantId), undefined);
  await wiped();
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
  assert.match((await world.say(SHOP, session, 'Do you wrap gifts?', { token: customer })).json.text, /Wrapping a gift is free/);
  assert.match((await world.say(SHOP, session, 'How many days are unused goods taken back?', { token: customer })).json.text, /21 days/);
  assert.match((await world.say(SHOP, session, 'track my order DS-90001', { token: customer })).json.text, /packed/);
  assert.equal((await ok(SHOP, 'demo-risk', '/policies')).active.version, 'own-1');
  const { items } = await ok(SHOP, 'demo-admin', '/actions');
  assert.ok(JSON.stringify(items).includes('custom.move_delivery'), 'what the tenant connected itself');
  assert.equal((await world.call(SHOP, '/v1/disclosure', { body: {}, token: customer })).json.brand.name, 'Mira');
  assert.deepEqual((await ok(SHOP, 'demo-admin', '/connect/drafts')).items, [], 'work in progress leaves no trace');
  assert.equal((await ok(SHOP, 'demo-admin', '/keys')).items.length, 0);
  assert.equal((await identity.roles.assignment(scope, { kind: 'staff', id: 'former-colleague' }))?.status, 'disabled');
  assert.equal((await ok(SHOP, 'demo-auditor', '/audit/verify', { body: {} })).verification.ok, true);
  const platform = (await ok(PLATFORM, 'demo-platform-auditor', '/platform/audit?limit=100')).items.map(({ body }: any) => body.type);
  for (const type of ['platform.tenant.exported', 'platform.tenant.erasing', 'platform.tenant.erased', 'platform.tenant.restoring', 'platform.tenant.restored']) assert.ok(platform.includes(type), type);
}
