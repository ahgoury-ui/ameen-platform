/** What bounds a request to a running server: its size, its number, and what an answer gives away. */
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { ENDPOINTS } from '../../packages/server/src/http/listener.js';
import { CALL_ENDPOINTS } from '../../packages/server/src/http/calls.js';
import { WHATSAPP_ENDPOINTS } from '../../packages/server/src/http/whatsapp.js';
import { TRIAL_ENDPOINTS } from '../../packages/server/src/http/trials.js';
import { BODY_STATUSES, ERROR_STATUSES } from '../../packages/server/src/http/reply.js';
import { demoStaff } from '../lib/demo.mjs';
import { SITE, key, worldOf } from './server-helpers.js';

/** A clock that stands still in the middle of a minute, so that no count begins anew while a test runs. */
function still(): { now(): number } {
  const at = Math.floor(Date.now() / 60_000) * 60_000 + 30_000;
  return { now: () => at };
}
const admin = demoStaff('demo-admin', 'demo-shop', ['tenant_admin']);

test('a body is refused by its size before it is read and before it is parsed, whether its length is told or not', async (t) => {
  const world = await worldOf(t, { config: { limits: { requestBytes: 2048 } } });
  const big = '{"input":'.padEnd(5000, '[');
  const told = await world.call('demo-shop', '/v1/chat', { body: big });
  assert.deepEqual([told.status, told.json.error.code, told.headers.connection], [413, 'validation_failed', 'close']);
  // Without a length, over a raw connection that never ends its body.
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(world.server.address.port, '127.0.0.1', () => {
      socket.write('POST /v1/chat HTTP/1.1\r\nhost: demo-shop.localhost\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n');
      socket.write(`${(4096).toString(16)}\r\n${'x'.repeat(4096)}\r\n`);
    });
    let text = '';
    socket.on('data', (part) => (text += part.toString()));
    socket.on('close', () => resolve(text));
    socket.on('error', reject);
    socket.setTimeout(5000, () => reject(new Error('no answer')));
  });
  assert.match(reply, /^HTTP\/1\.1 413 /);
  for (const [headers, body, status] of [[{ 'content-type': 'text/plain' }, '{}', 415], [{ 'content-type': 'application/x-www-form-urlencoded' }, 'a=1', 415], [{ 'content-encoding': 'gzip' }, '{}', 415], [{}, '{not json', 400], [{}, new Uint8Array([0x22, 0xff, 0x22]), 400]] as const) {
    assert.equal((await world.call('demo-shop', '/v1/chat', { body, headers })).status, status);
  }
});

test('a tenant can lower its limits: a customer above theirs is refused, others are not, and one record is written', async (t) => {
  const world = await worldOf(t, { server: { clock: still() } });
  await world.server.modules.web.set(tenantScope('demo-shop'), { origins: [SITE], limits: { customerRequestsPerMinute: 3, tenantRequestsPerMinute: 8 } }, admin);
  const open = (token?: string) => world.call('demo-shop', '/v1/disclosure', { body: {}, ...(token === undefined ? {} : { token }) });
  const ana = world.token('demo-shop', 'cust-ana');
  const statuses = [];
  for (let n = 0; n < 6; n += 1) statuses.push((await open(ana)).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429]);
  const over = await open(ana);
  assert.equal(over.json.error.code, 'rate_limited');
  assert.ok(Number(over.headers['retry-after']) >= 1 && Number(over.headers['retry-after']) <= 60);
  // What she has too many of is not taken from the tenant: five are left for the others.
  const others = [];
  for (let n = 0; n < 7; n += 1) others.push((await open(world.token('demo-shop', `cust-${n}`))).status);
  assert.deepEqual(others, [200, 200, 200, 200, 200, 429, 429]);
  assert.deepEqual((await world.ledger('demo-shop', 'server.limit.reached')).map(({ data }) => data['limit']), ['customer', 'tenant']);
});

test('the counts are kept in the store under a digest, for all nodes together', async (t) => {
  const world = await worldOf(t);
  const id = await world.session('demo-shop', world.token('demo-shop', 'cust-secret-name'));
  const page = await world.server.modules.store.storage.kv.list(tenantScope('demo-shop'), 'server.rate', { limit: 100 });
  assert.ok(page.items.length >= 2);
  assert.equal(JSON.stringify(page.items).includes('cust-secret-name'), false);
  const sessions = await world.server.modules.store.storage.kv.list(tenantScope('demo-shop'), 'server.sessions', { limit: 100 });
  assert.equal(JSON.stringify(sessions.items).includes('cust-secret-name'), false);
  assert.ok(sessions.items.length >= 1 && /^s_.{20,}/.test(id));
  assert.equal(JSON.stringify(sessions.items).includes(id.slice(2)), false, 'the id itself is not in the store');
});

test('failed sign-ins of one address are counted: after enough of them it is not asked any more, and the ledger is not filled', async (t) => {
  const world = await worldOf(t, { server: { clock: still() } });
  const statuses: number[] = [];
  for (let n = 0; n < 34; n += 1) statuses.push((await world.call('demo-shop', '/v1/disclosure', { body: {}, token: `junk-${n}` })).status);
  assert.deepEqual([statuses.filter((status) => status === 401).length, statuses.at(-1)], [30, 429]);
  assert.equal((await world.ledger('demo-shop', 'identity.authentication.refused')).length, 30);
  assert.deepEqual((await world.ledger('demo-shop', 'server.limit.reached')).map(({ data }) => data['limit']), ['sign_in']);
  // Everybody else behind this address goes on.
  assert.equal((await world.call('demo-shop', '/v1/disclosure', { body: {}, token: world.token('demo-shop', 'cust-9') })).status, 200);
  assert.equal((await world.call('demo-shop', '/v1/disclosure', { body: {} })).status, 200);
});

test('clients that vanish while they are let in leave nothing under way, and the stop is clean', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  for (let n = 0; n < 40; n += 1) {
    const socket = connect(world.server.address.port, '127.0.0.1');
    socket.on('error', () => undefined);
    await new Promise((resolve) => socket.once('connect', resolve));
    const [body, length] = n % 2 === 0 ? ['{"a"', 500] : ['{}', 2];
    socket.write(`POST /v1/chat HTTP/1.1\r\nhost: demo-shop.localhost\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ncontent-length: ${length}\r\n\r\n${body}`);
    await new Promise((resolve) => setTimeout(resolve, n % 4));
    socket.destroy();
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  await world.server.stop();
  assert.deepEqual(world.log.find(({ event }) => event === 'server.stopping')?.fields['inFlight'], 0);
  assert.equal(world.log.find(({ event }) => event === 'server.stopped')?.fields['clean'], true);
});

test('an error or a log line carries no token, no text of the customer and no stack trace', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-private-id');
  const session = await world.session('demo-shop', token);
  const secret = 'my-very-private-words';
  const answers = [
    await world.call('demo-shop', '/v1/chat', { body: { sessionId: session, idempotencyKey: key(), input: { kind: 'text', text: secret }, [secret]: 1 }, token }),
    await world.call('demo-shop', `/v1/${secret}`, { body: {}, token }),
    await world.call('demo-shop', '/v1/chat', { body: {}, token: `${token}${secret}` }),
    await world.call('demo-shop', '/v1/chat', { method: 'DELETE', token }),
  ];
  assert.deepEqual(answers.map((answer) => answer.status), [400, 404, 401, 405]);
  await world.say('demo-shop', session, secret, { token });
  const told = JSON.stringify(answers.map((answer) => answer.text));
  const logged = JSON.stringify(world.log);
  for (const text of [secret, token, 'cust-private-id', '    at ', 'node_modules', '127.0.0.1']) assert.equal(told.includes(text) || logged.includes(text), false, text);
  for (const answer of answers) assert.match(answer.json.requestId, /^request_/);
});

test('the description of the API names the endpoints there are, and health needs no tenant', async (t) => {
  const world = await worldOf(t);
  const { json } = await world.call('nobody', '/openapi.json');
  const described = Object.entries(json.paths as Record<string, object>).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`));
  assert.deepEqual(described.sort(), [...ENDPOINTS, ...WHATSAPP_ENDPOINTS, ...CALL_ENDPOINTS, ...TRIAL_ENDPOINTS, 'GET /livez', 'GET /readyz'].sort());
  // Every status the server can answer with is described, and no other: 200, and what an error can become.
  for (const endpoint of ENDPOINTS) {
    const [method = '', path = ''] = endpoint.split(' ');
    const documented = Object.keys(json.paths[path][method.toLowerCase()].responses).map(Number);
    const possible = [200, ...ERROR_STATUSES.filter((status) => method !== 'GET' || !BODY_STATUSES.includes(status))];
    assert.deepEqual(documented.sort(), possible.sort(), endpoint);
  }
  assert.deepEqual([(await world.call('nobody', '/livez')).json, (await world.call('nobody', '/readyz')).json], [{ status: 'alive' }, { status: 'ready' }]);
});

test('consent: the text in force is shown, agreed to by its version, and withdrawn', async (t) => {
  const world = await worldOf(t);
  const scope = tenantScope('demo-shop');
  const { consent } = world.server.modules.trust;
  const actor = { kind: 'staff', id: 'demo-admin' } as const;
  await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use your orders to answer you.' }, actor });
  await consent.activateVersion(scope, { purpose: 'service', version: '1', actor });
  const token = world.token('demo-shop', 'cust-1');
  const status = await world.call('demo-shop', '/v1/consent?purpose=service&locale=ar', { token });
  assert.deepEqual(status.json, { items: [{ purpose: 'service', version: '1', locale: 'en', text: 'We use your orders to answer you.', granted: false, reason: 'never_given' }] });
  const change = (body: object, more: object = { token }) => world.call('demo-shop', '/v1/consent', { body: { purpose: 'service', ...body }, ...more });
  assert.equal((await change({ granted: true, version: '1' }, {})).status, 401, 'somebody who has not signed in cannot agree');
  assert.equal((await change({ granted: true, version: '0' })).status, 409);
  assert.equal((await change({ granted: true, version: '1', locale: 'ar' })).json.granted, true);
  assert.equal((await consent.check(scope, { subjectId: 'cust-1', purpose: 'service' })).granted, true);
  assert.deepEqual([(await change({ granted: false })).json.granted, (await change({ granted: false })).json.reason], [false, 'withdrawn']);
  assert.equal((await world.call('demo-shop', '/v1/consent?purpose=other', { token })).status, 404);
});

test('bad tokens of one address that wait for a slow check leave the tenant places for its other customers', async (t) => {
  const world = await worldOf(t, { server: { clock: still() }, config: { limits: { tenantRequestsInFlight: 40 }, server: { trustedProxies: ['127.0.0.1'] } } });
  const ask = (address: string, token?: string) => world.call('demo-shop', '/v1/disclosure', { body: {}, headers: { 'x-forwarded-for': address }, ...(token === undefined ? {} : { token }) });
  for (let n = 0; n < 30; n += 1) assert.equal((await ask('198.51.100.1', 'not.a.token')).status, 401);
  // From here on no check past the limit ends before the test says so.
  const identity = world.server.modules.identity as { authenticate: typeof world.server.modules.identity.authenticate };
  const real = identity.authenticate;
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  identity.authenticate = async (scope, credential, options) => {
    if (options?.unrecorded) await opened;
    return real(scope, credential, options);
  };
  let turnedAway = 0;
  const flood = Array.from({ length: 60 }, async () => {
    const { status } = await ask('198.51.100.1', 'not.a.token');
    if (status === 503) turnedAway += 1;
    return status;
  });
  // Ten are in the line, a quarter of forty. The others have their answer before any check ended.
  const until = Date.now() + 10_000;
  while (turnedAway < 50 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
  const others = await Promise.all([ask('203.0.113.7', world.token('demo-shop', 'cust-ana')), ask('203.0.113.8')]);
  open();
  const statuses = await Promise.all(flood);
  assert.deepEqual(others.map(({ status }) => status), [200, 200]);
  assert.deepEqual([statuses.filter((status) => status === 503).length, statuses.filter((status) => status === 429).length], [50, 10]);
});

for (const [forwardedHost, reached] of [['believe', 'demo-hotel'], ['ignore', 'demo-shop']] as const) {
  test(`FORWARDED_HOST=${forwardedHost}: a host that the proxy hands on leads to ${reached}`, async (t) => {
    const world = await worldOf(t, { tenants: ['demo-shop', 'demo-hotel'], config: { server: { trustedProxies: ['127.0.0.1'], forwardedHost } } });
    const { status, json } = await world.call('demo-shop', '/admin/session', { headers: { 'x-forwarded-host': 'demo-hotel.localhost' } });
    assert.deepEqual([status, json.tenantId], [200, reached]);
  });
}
