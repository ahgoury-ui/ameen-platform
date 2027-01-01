/** The sign-in of a trial, tried from every side, and what a trial cannot do: one rule, held against the whole table of routes. Decision 0128. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLES } from '@ameen/identity';
import { isoTimestamp, platformScope, systemClock, tenantScope, withTenant, type Principal, type Tenant } from '@ameen/kernel';
import { mayInTrial } from '@ameen/control-plane';
import { CONSOLE_HOST } from '../lib/demo-staff.mjs';
import { seedDemoTenant } from '../lib/demo.mjs';
import { send } from '../lib/http-client.mjs';
import { PLATFORM } from './admin-helpers.js';
import { byWords, modelWorld } from './model-routes.js';
import { DAY, HOUR, MINUTE, SIGN_UP_HOST, TRIALS, chatWord, comesIn, trialWorld, type TrialWorld } from './trial-kit.js';

const PATHS = ['/admin/api/me', '/admin/api/audit', '/admin/api/switches'];
const wordIn = (cookie: string | undefined): string => String(cookie).split('=')[1] ?? '';
const withDemo = async (world: TrialWorld): Promise<void> => {
  const { signIn, staff } = world;
  await seedDemoTenant(world.server.modules, { tenant: 'demo-shop', pack: 'generic', signIn, staff, origins: [] });
};
const ask = (world: TrialWorld, host: string, path: string, one: { readonly token?: string; readonly headers?: Record<string, string>; readonly body?: object } = {}) => send(world.server.address, host, path, one).then(({ status }) => status);

test('the words of a trial open that trial and nothing else, each on its own side', async (t) => {
  const world = await trialWorld(t);
  await withDemo(world);
  const [one, two] = [await comesIn(world), await comesIn(world, { address: 'two@visitors.example' })];
  const [cookie, chat] = [String(one.visitor.cookie(one.host)), await chatWord(one)];
  const word = wordIn(cookie);
  const own = { 'x-ameen-console': '1' };
  for (const path of PATHS) assert.equal(await ask(world, one.host, path, { headers: { cookie, ...own } }), 200, path);
  assert.equal(await ask(world, one.host, '/v1/disclosure', { token: chat, body: {} }), 200);

  for (const path of PATHS) {
    // At another trial, at a tenant, at the operator's console; in the cookie they know and as a token.
    for (const host of [two.host, 'demo-shop.localhost', CONSOLE_HOST]) {
      const at = host === CONSOLE_HOST ? path.replace('/api/', '/api/platform/') : path;
      for (const given of [word, chat]) {
        for (const name of ['ameen_trial', '__Host-ameen_trial', 'ameen_console_session']) assert.equal(await ask(world, host, at, { headers: { cookie: `${name}=${given}`, ...own } }), 401, `${host} ${at} ${name}`);
        assert.equal(await ask(world, host, at, { token: given }), 401, `${host} ${at}`);
      }
    }
    // On the wrong side of its own trial.
    assert.equal(await ask(world, one.host, path, { headers: { cookie: `ameen_trial=${chat}`, ...own } }), 401);
    for (const token of [word, chat]) assert.equal(await ask(world, one.host, path, { token }), 401, 'the console takes the cookie alone');
  }
  for (const [host, token] of [[one.host, word], [two.host, chat], ['demo-shop.localhost', chat], ['demo-shop.localhost', word]] as const) assert.equal(await ask(world, host, '/v1/disclosure', { token, body: {} }), 401, host);
  // The cookie counts only for the console's own page.
  assert.equal(await ask(world, one.host, '/admin/api/switches', { headers: { cookie } }), 403);
  assert.equal(await ask(world, one.host, '/trial/token', { headers: { cookie, origin: 'https://www.demo-shop.example' }, body: {} }), 403);
  assert.equal(await ask(world, one.host, '/trial/token', { headers: { origin: `http://${one.host}` }, body: {} }), 401);
});

test('nobody else gets into a trial: not without a sign-in, not with a token of a tenant, and not the operator', async (t) => {
  const world = await trialWorld(t);
  await withDemo(world);
  const { host, id } = await comesIn(world);
  const key = await world.ok('demo-shop', 'demo-admin', '/keys', { body: { name: 'one', subject: 'demo-bot', kind: 'service', roles: ['service'] } }).catch(() => undefined);
  const tokens = [world.staff.token('demo-shop', 'demo-admin'), world.staff.token(PLATFORM, 'demo-owner'), world.staff.token(id, 'demo-admin'), world.token('demo-shop', 'customer-1001'), world.token(id, 'customer-1001'), String(key?.key ?? 'ak_none')];
  for (const token of tokens) {
    for (const path of PATHS) {
      assert.equal(await ask(world, host, path, { token }), 401, path);
      assert.equal(await ask(world, host, path, { headers: { cookie: `ameen_console_session=${token}; ameen_trial=${token}`, 'x-ameen-console': '1' } }), 401, path);
    }
    assert.equal(await ask(world, host, '/v1/disclosure', { token, body: {} }), 401);
  }
  assert.deepEqual([await ask(world, host, '/v1/disclosure', { body: {} }), await ask(world, host, '/v1/chat', { body: {} }), await ask(world, host, PATHS[0] as string)], [401, 401, 401], 'nor without anything');
  const offered = await send(world.server.address, host, '/admin/session', {});
  assert.deepEqual([offered.status, offered.json.signIn], [200, []]);
  for (const path of ['/admin/session/start', '/admin/session/callback?code=x&state=y']) assert.notEqual(await ask(world, host, path), 200);
  // A trial is at its own host, and only trials are there.
  for (const other of [`${id}.localhost`, `demo-shop.${TRIALS}`, `x.${id}.${TRIALS}`, TRIALS, `ameen-platform.${TRIALS}`, `trial-aaaaaaaaaaaaaaaa.${TRIALS}`, SIGN_UP_HOST]) assert.equal(await ask(world, other, '/admin/session'), 404, other);
  assert.equal(await ask(world, 'demo-shop.localhost', '/admin/session'), 200);
});

test('a sign-in ends with its hours, with signing out, and with the trial, and takes the chat with it', async (t) => {
  const world = await trialWorld(t, { signUp: { days: 1 } });
  const one = await comesIn(world);
  const chat = await chatWord(one);
  const isIn = async (): Promise<number> => (await one.visitor.api(one.host, '/admin/api/me')).status;
  await world.later(HOUR + MINUTE);
  assert.deepEqual([await ask(world, one.host, '/v1/disclosure', { token: chat, body: {} }), await isIn()], [401, 200], 'the chat asks for a new word after an hour');
  const fresh = await chatWord(one);
  const cookie = String(one.visitor.cookie(one.host));
  const out = await one.visitor.api(one.host, '/admin/session/end', { method: 'POST' });
  assert.equal(out.status, 204, out.text);
  one.visitor.keep(one.host, cookie);
  assert.deepEqual([await isIn(), await ask(world, one.host, '/v1/disclosure', { token: fresh, body: {} })], [401, 401], 'also for somebody who kept the cookie');
  assert.deepEqual([(await world.ledger(one.id, 'server.staff.signed_in')).length, (await world.ledger(one.id, 'server.staff.signed_out')).length], [1, 1]);

  const again = await comesIn(world);
  assert.equal(again.id, one.id);
  await world.later(12 * HOUR);
  assert.equal((await again.visitor.api(again.host, '/admin/api/me')).status, 401, 'after twelve hours');
  const last = await comesIn(world);
  const [word, kept] = [await chatWord(last), String(last.visitor.cookie(last.host))];
  // No round has come: the server that is asked looks at the clock itself.
  await world.later(DAY - 13 * HOUR, true);
  assert.deepEqual([await ask(world, last.host, '/v1/disclosure', { token: word, body: {} }), await ask(world, last.host, '/admin/api/me', { headers: { cookie: kept, 'x-ameen-console': '1' } })], [404, 404]);
});

/** Somebody with every role there is for a tenant. */
const mighty = (id: string): Principal => ({ kind: 'staff', id: 'mighty', tenantId: tenantScope(id).tenantId, authLevel: 'step_up', roles: Object.entries(ROLES).filter(([, { level }]) => level === 'tenant').map(([name]) => name), scopes: [], authenticatedAt: isoTimestamp(systemClock) });

test('no route that changes something or gives out a file is open to a trial, whatever roles its person had, but three', async (t) => {
  const world = await trialWorld(t);
  const inside = await comesIn(world);
  const { controlPlane, store } = world.server.modules;
  const routes = controlPlane.routes.filter(({ level }) => level === 'tenant');
  const open = routes.filter(mayInTrial).filter(({ method }) => method !== 'GET').map(({ method, path }) => `${method} ${path}`);
  assert.deepEqual(open.sort(), ['POST /audit/verify', 'POST /conversations/search', 'PUT /switches']);
  assert.deepEqual(routes.filter(mayInTrial).filter(({ file }) => file !== undefined), []);
  // One that only reads and gives a file, as somebody may add.
  assert.deepEqual([mayInTrial({ method: 'GET', writes: false, file: 'text/csv' }), mayInTrial({ method: 'GET', writes: false })], [false, true]);

  const tenant = (await store.platform.tenants.get(platformScope(), tenantScope(inside.id).tenantId))?.tenant as Tenant;
  const scope = tenantScope(inside.id);
  let refused = 0;
  for (const route of routes) {
    const path = route.path.replace(/:\w+/g, 'some-id');
    const isOpen = mayInTrial(route);
    const error = await withTenant(tenant, () => controlPlane.handle({ level: 'tenant', method: route.method, path, input: {}, scope, by: mighty(inside.id) })).then(() => undefined, (one: { code: string; details?: { reason?: string } }) => one);
    assert.equal(error?.code === 'forbidden' && error.details?.reason === 'trial', !isOpen, `${route.method} ${route.path}: ${error?.code}`);
    if (isOpen) continue;
    refused += 1;
    // The same as it comes from outside, signed in as the one person.
    const answer = await inside.visitor.api(inside.host, `/admin/api${path}`, { method: route.method, ...(route.method === 'GET' ? {} : { body: {} }) });
    assert.equal(answer.status, 403, `${route.method} ${route.path}: ${answer.status}`);
  }
  assert.ok(refused > 50, `${refused} are refused`);
  // None of the operator's routes is there at all.
  for (const route of controlPlane.routes.filter(({ level }) => level === 'platform')) assert.equal((await inside.visitor.api(inside.host, `/admin/api${route.path.replace(/:\w+/g, 'some-id')}`, { method: route.method, ...(route.method === 'GET' ? {} : { body: {} }) })).status, 404, route.path);
  // The record says that it was tried; the switch of the trial is its person's.
  assert.ok((await world.ledger(inside.id, 'server.request.refused')).some(({ data }) => data['reason'] === 'trial'));
  assert.equal((await inside.visitor.api(inside.host, '/admin/api/switches', { method: 'PUT', body: { mode: 'stopped', reason: 'to see what it does' } })).status, 200);
});

test('a trial reaches no other system, and asks no model unless the operator names one, and then only that and so much a day', async (t) => {
  for (const named of [undefined, { routes: ['now'], dailyTokens: 400 }, { routes: ['now'], dailyTokens: 100_000 }]) {
    const { config, fetcher, asked } = modelWorld(t, byWords);
    const world = await trialWorld(t, { config, server: { fetcher }, ...(named ? { signUp: { models: named } } : {}) });
    const inside = await comesIn(world, { pack: 'generic' });
    const token = await chatWord(inside);
    const { sessionId } = (await send(world.server.address, inside.host, '/v1/disclosure', { token, body: {} })).json;
    for (const [at, text] of ['I would like to know something about it all', 'And what about the thing from yesterday', 'Tell me about that other matter', 'Something else entirely then'].entries()) {
      const answer = await send(world.server.address, inside.host, '/v1/chat', { token, body: { sessionId, idempotencyKey: `turn-number-${at}`, input: { kind: 'text', text } } });
      assert.equal(answer.status, 200, answer.text);
    }
    const scope = tenantScope(inside.id);
    const { settings } = await world.server.modules.models.settings.get(scope);
    assert.deepEqual([settings.allowedRoutes, settings.budgets], [named?.routes ?? ['no-route-for-trials'], { daily: { tokens: named?.dailyTokens ?? 0 } }]);
    if ((named?.dailyTokens ?? 0) < 1000) assert.deepEqual(asked, [], 'not even one call fits into that');
    else assert.ok(asked.length > 0 && asked.every((model) => model === 'now-model'), asked.join());
    for (const check of [world.server.modules.outbound.check(inside.id, 'https://www.demo-shop.example'), world.server.modules.outbound.checkHost(inside.id, 'postgres', 'db.demo-shop.example', 5432, false)]) await assert.rejects(check, { details: { reason: 'trial' } });
    await world.server.stop();
  }
});
