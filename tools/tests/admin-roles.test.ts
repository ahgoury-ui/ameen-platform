/** Who may do what over the admin API, tried on the one table of its endpoints: every route with every role, and with everyone who is no staff of that tenant. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Route } from '@ameen/control-plane';
import { ROLES } from '@ameen/identity';
import { SecretValue, tenantScope, type JsonObject } from '@ameen/kernel';
import { CONSOLE_HOST, PLATFORM_STAFF, TENANT_STAFF } from '../lib/demo-staff.mjs';
import { send } from '../lib/http-client.mjs';
import { ACCESS, LETTERS } from './admin-access.js';
import { PLATFORM, adminWorld, hostOf } from './admin-helpers.js';

const SHOP = 'demo-shop';
/** A path of the route that leads to nothing that is there. */
const pathOf = ({ path }: Route): string => path.replace(/:[a-z]+/gi, 'nothing-there');
/** A body no route accepts, so that a request that gets past the permission stops before it changes anything. */
const NONSENSE = { 'no-such-field': true };
const needs = ({ permission }: Route): readonly string[] => (permission === 'signed-in' ? [] : permission);

test('every route names a permission, says what it does, and is in the description of the API', async (t) => {
  const world = await adminWorld(t);
  const { routes } = world.server.modules.controlPlane;
  assert.ok(routes.length > 70, String(routes.length));
  const keys = routes.map(({ method, path }) => `${method} ${path}`);
  assert.equal(new Set(keys).size, keys.length, 'no two routes answer to one address');
  for (const route of routes) {
    if (route.permission === 'signed-in') assert.match(route.path, /^(\/platform)?\/me$/, 'only the caller\'s own sign-in needs no permission');
    else assert.ok(route.permission.length > 0);
    assert.match(route.summary, /^[A-Z].+\.$/);
    // A route of the platform needs a permission no tenant can give.
    if (route.level === 'platform' && route.permission !== 'signed-in') for (const permission of route.permission) assert.match(permission, /^platform\./, route.path);
    if (route.level === 'tenant' && route.permission !== 'signed-in') for (const permission of route.permission) assert.doesNotMatch(permission, /^platform\./, route.path);
  }
  const described = (await send(world.server.address, hostOf(SHOP), '/admin/openapi.json')).json as { paths: Record<string, Record<string, { 'x-permission': string[] }>> };
  const operations = Object.entries(described.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, one]) => `${method.toUpperCase()} ${path} ${one['x-permission'].join()}`)).sort();
  assert.deepEqual(operations, routes.map((route) => `${route.method} /admin/api${route.path.replace(/:([a-z]+)/gi, '{$1}')} ${needs(route).join()}`).sort());
});

test('each role reaches exactly the routes that are written down for it, and the auditors reach none that writes', async (t) => {
  const world = await adminWorld(t);
  const { routes } = world.server.modules.controlPlane;
  assert.deepEqual(routes.map(({ method, path }) => `${method} ${path}`).sort(), Object.keys(ACCESS).sort(), 'every route is written down, and every one that is written down is there');
  for (const [where, people, level] of [[SHOP, TENANT_STAFF, 'tenant'], [PLATFORM, PLATFORM_STAFF, 'platform']] as const) {
    for (const { id, role } of people) {
      const held = new Set<string>(ROLES[role]?.permissions);
      const letter = (LETTERS[level] as Readonly<Record<string, string>>)[role] as string;
      for (const route of routes.filter((one) => one.level === level)) {
        const [reach, clear] = ACCESS[`${route.method} ${route.path}`] as readonly [string, string?];
        const allowed = reach.includes(letter);
        assert.equal(route.personal !== undefined, clear !== undefined, `personal data: ${route.path}`);
        if (allowed && route.personal && clear !== undefined) assert.equal(held.has(route.personal.clearWith), clear.includes(letter), `${role} ${route.path}: sees people`);
        if (role.endsWith('auditor') && route.writes) assert.equal(allowed, false, `${role} could write with ${route.method} ${route.path}`);
        const answer = await world.ask(where, id, `${pathOf(route)}${route.method === 'GET' ? '?no-such-field=1' : ''}`, { method: route.method, ...(route.method === 'GET' ? {} : { body: NONSENSE }) });
        // Past the permission it is the nonsense that is refused.
        assert.equal(answer.status, allowed ? 400 : 403, `${role} ${route.method} ${route.path}: ${answer.status} ${answer.text}`);
      }
    }
  }
});

test('a route of the platform does not exist at a tenant\'s host, nor one of a tenant at the platform\'s', async (t) => {
  const world = await adminWorld(t);
  for (const route of world.server.modules.controlPlane.routes) {
    const [where, token] = route.level === 'tenant' ? [CONSOLE_HOST, world.staff.token(PLATFORM, 'demo-owner')] : [hostOf(SHOP), world.staff.tokenInside(SHOP, 'demo-owner')];
    const answer = await send(world.server.address, where, `/admin/api${pathOf(route)}`, { method: route.method, token, ...(route.method === 'GET' ? {} : { body: NONSENSE }) });
    assert.equal(answer.status, 404, `${route.method} ${route.path}: ${answer.text}`);
  }
});

test('a customer, an API key, staff of another tenant and nobody get nowhere, whatever they were given and whatever they say', async (t) => {
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-bank'] });
  const { identity, controlPlane } = world.server.modules;
  const scope = tenantScope(SHOP);
  const admin = { kind: 'staff', id: 'demo-admin', tenantId: scope.tenantId, authLevel: 'authenticated', roles: ['tenant_admin'], scopes: [], authenticatedAt: new Date().toISOString() } as const;
  const { key } = await identity.apiKeys.issue(scope, { name: 'too much', roles: ['tenant_admin'], by: admin });
  assert.equal((await identity.authenticate(scope, { kind: 'api_key', key: new SecretValue(key.reveal()) })).kind, 'service', 'the key itself is good');
  const strangers: Record<string, { readonly token?: string; readonly status: number }> = {
    customer: { token: world.token(SHOP, 'cust-1'), status: 403 },
    'an API key with the role of an admin': { token: key.reveal(), status: 401 },
    'the admin of another tenant': { token: world.staff.token('demo-bank', 'demo-admin'), status: 401 },
    'the operator without a token for this tenant': { token: world.staff.token(PLATFORM, 'demo-owner'), status: 401 },
    nobody: { status: 401 },
    'a made-up token': { token: 'a.b.c', status: 401 },
  };
  for (const [who, { token, status }] of Object.entries(strangers)) {
    for (const path of ['/me', '/roles', '/audit', '/tenant', '/conversations/search']) {
      const post = path === '/conversations/search';
      const answer = await send(world.server.address, hostOf(SHOP), `/admin/api${path}`, { method: post ? 'POST' : 'GET', ...(post ? { body: {} } : {}), ...(token === undefined ? {} : { token }), headers: { 'x-tenant-id': SHOP, 'x-role': 'tenant_admin' } });
      assert.equal(answer.status, status, `${who} ${path}: ${answer.text}`);
      assert.doesNotMatch(answer.text, /demo-admin|stack|node_modules/);
    }
  }
  // Nothing a request says names another tenant: a field that tries is refused, and the answer is about the host's.
  assert.equal((await world.ask(SHOP, 'demo-admin', '/tenant?tenantId=demo-bank')).status, 400);
  assert.equal((await world.ok(SHOP, 'demo-admin', '/tenant', { headers: { 'x-tenant-id': 'demo-bank' } })).tenant.id, SHOP);
  assert.ok(controlPlane.routes.length > 0);
});

test('someone whose sign-in was disabled, or whose role was taken away, is stopped at the next request', async (t) => {
  const world = await adminWorld(t);
  await world.put(SHOP, 'demo-admin', '/roles', { kind: 'staff', subject: 'demo-engineer', disabled: true });
  assert.equal((await world.ask(SHOP, 'demo-engineer', '/me')).status, 403);
  // Nobody changes their own.
  assert.equal((await world.ask(SHOP, 'demo-admin', '/roles', { method: 'PUT', body: { kind: 'staff', subject: 'demo-admin', roles: ['tenant_admin', 'risk'], version: 0 } })).status, 403);
});

test('nothing that is replaced as a whole is replaced by somebody who did not see what is there now', async (t) => {
  const world = await adminWorld(t, { settings: { tokenServices: { main: { tokenEndpoint: 'https://93.184.215.14/token', clientId: 'ameen', audiences: ['orders'] } } } });
  const bodies: Readonly<Record<string, readonly [who: string, body: JsonObject]>> = {
    '/tenant/web': ['demo-admin', { settings: { origins: ['https://www.demo-shop.example'], limits: {} } }],
    '/tenant/access': ['demo-admin', { anonymousCustomers: false }],
    '/roles': ['demo-admin', { kind: 'staff', subject: 'somebody', roles: ['auditor'], disabled: false }],
    '/agents': ['demo-engineer', { id: 'partner', displayName: 'Partner', scopes: [], disabled: false }],
    '/exchanges': ['demo-security', { audience: 'orders', exchanger: 'token-service', settings: { service: 'main' } }],
    '/models': ['demo-engineer', { settings: { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 100 }, reason: 'shorter answers' }],
  };
  const { draft, version } = await world.ok(SHOP, 'demo-engineer', '/connect/drafts', { body: { title: 'Orders', pack: 'generic' } });
  const drafted = `/connect/drafts/${draft.id}`;
  const replacing = world.server.modules.controlPlane.routes.filter(({ method, level, path }) => method === 'PUT' && level === 'tenant' && path !== '/switches').map(({ path }) => path);
  assert.deepEqual(replacing.sort(), [...Object.keys(bodies), '/connect/drafts/:id'].sort());
  const changed = { title: 'Orders again', pack: 'generic', brand: null, notices: {}, connection: null, choices: {} };
  for (const [path, [who, body]] of [...Object.entries(bodies), [drafted, ['demo-business', { content: changed }]] as const]) {
    const ask = async (version?: number): Promise<number> => (await world.ask(SHOP, who, path, { method: 'PUT', body: { ...body, ...(version === undefined ? {} : { version }) } })).status;
    assert.equal(await ask(), 400, `${path}: without a version`);
    const { version: seen } = path === drafted ? { version: version as number } : await world.overSeen(SHOP, who, path, body) as { version: number };
    assert.equal(await ask(seen + 1), 409, `${path}: one that is not there`);
    assert.equal(await ask(seen), 200, path);
    assert.equal(await ask(seen), 409, `${path}: the same form sent again after somebody else's`);
  }
});
