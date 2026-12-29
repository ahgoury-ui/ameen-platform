/** One process from start to stop: what it refuses to start on, what its roles do, and that a stop loses nothing. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SecretValue, cryptoRegistry, platformScope, tenantScope, withTenant, type TenantId } from '@ameen/kernel';
import { RESUME_QUEUE } from '@ameen/agent-runtime';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import { startServer, type LogFields } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { connectDemoTenant, createDemoSignIn, seedDemoTenant } from '../lib/demo.mjs';
import { eventsOf, send } from '../lib/http-client.mjs';
import { ROOT, key, worldOf, type World } from './server-helpers.js';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** A new directory. Remove it with the second function, registered last: what runs after a test runs in the order it was registered. */
const folder = (): readonly [directory: string, remove: () => void] => {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-server-'));
  return [directory, () => rmSync(directory, { recursive: true, force: true, maxRetries: 5 })];
};

/** A shop whose system answers a look at an order only when the test lets it. */
async function slowShop(t: TestContext, config: Record<string, unknown> = {}): Promise<{ world: World; token: string; session: string; asked: Promise<void>; release: () => void }> {
  let release: () => void = () => undefined;
  let reached: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => (reached = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  const transport = async (): Promise<TransportReply> => {
    reached();
    await held;
    return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"orders":[{"order":"DS-90001","state":"packed"}]}') };
  };
  const world = await worldOf(t, { tenants: [], config, server: { transport } });
  const people = await seedDemoTenant(world.server.modules, { tenant: 'demo-shop', pack: 'generic', signIn: world.signIn });
  await connectDemoTenant(world.server.modules, { tenant: 'demo-shop', pack: 'generic', location: 'https://93.184.215.14/api', people });
  const token = world.token('demo-shop', 'cust-1');
  return { world, token, session: await world.session('demo-shop', token), asked, release };
}

test('a stop: not ready first, the turn that runs is finished and answered, new requests are sent elsewhere, and a second signal changes nothing', async (t) => {
  const { world, token, session, asked, release } = await slowShop(t);
  const running = world.say('demo-shop', session, 'track my order DS-90001', { token });
  const streamed = world.call('demo-shop', '/v1/chat/stream', { body: { sessionId: await world.session('demo-shop', token), idempotencyKey: key(), input: { kind: 'text', text: 'track my order DS-90001' } }, token });
  await asked;
  const stop = world.server.stop();
  assert.equal(world.server.stop(), stop, 'one stop, however often it is asked for');
  assert.equal((await world.call('demo-shop', '/readyz')).status, 503);
  assert.equal((await world.call('demo-shop', '/v1/disclosure', { body: {}, token })).status, 200, 'served as long as the balancer may not have noticed');
  await pause(700);
  await assert.rejects(world.call('demo-shop', '/v1/disclosure', { body: {}, token }), 'the port is closed by now');
  release();
  const answer = await running;
  assert.deepEqual([answer.status, answer.json.status], [200, 'answered'], answer.text);
  assert.match(answer.json.text, /packed/);
  assert.equal(eventsOf((await streamed).text).at(-1)?.event, 'done');
  await stop;
  assert.ok(world.log.some(({ event, fields }) => event === 'server.stopped' && fields['clean'] === true));
  assert.equal(world.log.some(({ level }) => level === 'error'), false, JSON.stringify(world.log.filter(({ level }) => level === 'error')));
});

test('a turn that does not end in time does not hold up the stop: the client of a stream is told to ask again', async (t) => {
  const { world, token, session, asked, release } = await slowShop(t, { server: { shutdownGraceMs: 300 } });
  const own = key();
  const body = { sessionId: session, idempotencyKey: own, input: { kind: 'text', text: 'track my order DS-90001' } };
  const streamed = world.call('demo-shop', '/v1/chat/stream', { body, token });
  await asked;
  const started = Date.now();
  await world.server.stop();
  assert.ok(Date.now() - started < 8000);
  const last = eventsOf((await streamed).text).at(-1);
  assert.deepEqual([last?.event, last?.data.error.code, last?.data.error.retryable], ['error', 'unavailable', true]);
  release();
});

test('a client that goes away does not stop its turn', async (t) => {
  const { world, token, session, asked, release } = await slowShop(t);
  const own = key();
  const body = JSON.stringify({ sessionId: session, idempotencyKey: own, input: { kind: 'text', text: 'track my order DS-90001' } });
  const socket = connect(world.server.address.port, '127.0.0.1', () => socket.write(`POST /v1/chat HTTP/1.1\r\nhost: demo-shop.localhost\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
  await asked;
  socket.destroy();
  release();
  const again = await world.call('demo-shop', '/v1/chat', { body, token });
  assert.match(again.json.text, /packed/, again.text);
});

test('a turn whose node died is taken up by the worker of another node, and its job is settled', async (t) => {
  const [directory, remove] = folder();
  const store = { kind: 'sqlite', path: join(directory, 'store.db') };
  let hang = true;
  let giveUp: (error: Error) => void = () => undefined;
  const reply = { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"orders":[{"order":"DS-90001","state":"packed"}]}') };
  let reached: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => (reached = resolve));
  let ahead = 0;
  const clock = { now: () => Date.now() + ahead };
  const signer = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const node = (role: string) => worldOf(t, { tenants: [], config: { role, store, trust: { signingKeyRef: 'env:SIGNING_KEY' }, server: { shutdownGraceMs: 200 } }, server: { clock, environment: { SIGNING_KEY: signer }, transport: async () => (reached(), hang ? new Promise<never>((_resolve, reject) => (giveUp = reject)) : reply) } });
  const edge = await node('edge');
  const people = await seedDemoTenant(edge.server.modules, { tenant: 'demo-shop', pack: 'generic', signIn: edge.signIn });
  await connectDemoTenant(edge.server.modules, { tenant: 'demo-shop', pack: 'generic', location: 'https://93.184.215.14/api', people });
  const token = edge.token('demo-shop', 'cust-1');
  const session = await edge.session('demo-shop', token);
  const own = key();
  const lost = edge.say('demo-shop', session, 'track my order DS-90001', { token, key: own }).catch(() => undefined);
  await asked;
  await edge.server.stop();
  await lost;
  hang = false;
  ahead = 130_000;
  const worker = await node('worker');
  t.after(remove);
  assert.equal((await worker.call('demo-shop', '/v1/disclosure', { body: {}, token })).status, 404, 'a worker serves no API');
  assert.equal((await worker.call('demo-shop', '/readyz')).status, 200);
  for (let n = 0; n < 100 && !worker.log.some(({ event }) => event === 'worker.turn.resumed'); n += 1) await pause(100);
  assert.ok(worker.log.some(({ event }) => event === 'worker.turn.resumed'), JSON.stringify(worker.log));
  const scope = tenantScope('demo-shop');
  assert.equal((await worker.server.modules.store.platform.leaseJobs(platformScope(), [RESUME_QUEUE], { workerId: 'w', leaseMs: 1000 })).length, 0, 'the job is settled');
  assert.equal((await worker.server.modules.trust.ledger.verify(scope)).ok, true);
  // The node that died is gone for good in truth; here its call is ended so that the test can end.
  giveUp(new Error('gone'));
});

test('a turn taken up by a node that never served the tenant reads a date in the tenant\'s zone', async (t) => {
  const [directory, remove] = folder();
  // A zone in which it is another day than in UTC now, whenever this runs.
  const hour = new Date().getUTCHours();
  const zone = hour >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
  const tomorrow = new Date(Date.now() + (hour >= 10 ? 14 : -11) * 3_600_000 + 24 * 3_600_000).toISOString().slice(0, 10);
  let ahead = 0;
  let giveUp: (error: Error) => void = () => undefined;
  const asked: string[] = [];
  const signer = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const node = (role: string) => worldOf(t, {
    tenants: [], config: { role, store: { kind: 'sqlite', path: join(directory, 'store.db') }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, server: { shutdownGraceMs: 200 } },
    server: { clock: { now: () => Date.now() + ahead }, environment: { SIGNING_KEY: signer }, transport: async (request) => {
      asked.push(`${role} ${JSON.stringify(request)}`);
      if (role === 'edge') return new Promise<never>((_resolve, reject) => (giveUp = reject));
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"currency":"AED","rooms":[{"room":"Garden","rate":500}]}') };
    } },
  });
  const edge = await node('edge');
  const people = await seedDemoTenant(edge.server.modules, { tenant: 'demo-hotel', pack: 'hospitality', signIn: edge.signIn });
  await connectDemoTenant(edge.server.modules, { tenant: 'demo-hotel', pack: 'hospitality', location: 'https://93.184.215.14/api', people });
  await edge.server.modules.web.set(tenantScope('demo-hotel'), { origins: [], timeZone: zone, limits: {} }, people.admin);
  const token = edge.token('demo-hotel', 'cust-1');
  const session = await edge.session('demo-hotel', token);
  const lost = edge.say('demo-hotel', session, 'do you have a room available for 2 nights', { token });
  assert.equal((await lost).json.status, 'needs_input');
  const cut = edge.say('demo-hotel', session, 'tomorrow', { token }).then((answer) => answer.text, String);
  for (let n = 0; n < 200 && asked.length === 0; n += 1) await pause(20);
  assert.match(asked[0] ?? '', new RegExp(`edge .*arriveOn=${tomorrow}`), await Promise.race([cut, pause(10).then(() => 'still asked')]));
  await edge.server.stop();
  await cut;
  ahead = 130_000;
  const worker = await node('worker');
  t.after(remove);
  for (let n = 0; n < 100 && !worker.log.some(({ event }) => event === 'worker.turn.resumed'); n += 1) await pause(100);
  assert.match(asked[1] ?? 'the worker did not get so far as to ask', new RegExp(`worker .*arriveOn=${tomorrow}`));
  giveUp(new Error('gone'));
});

test('damage to a tenant\'s ledger is written to the platform\'s own ledger and to the log', async (t) => {
  const world = await worldOf(t);
  const { store, trust } = world.server.modules;
  const scope = tenantScope('demo-shop');
  await world.session('demo-shop');
  const { last } = await store.storage.events.bounds(scope, 'trust.ledger');
  // Somebody with the database appends a record that continues nothing.
  await store.storage.events.append(scope, 'trust.ledger', [{ type: 'ledger.entry', data: { forged: true } }], { expectedSequence: last });
  await assert.rejects(trust.ledger.append(scope, { type: 'test.entry', actor: { kind: 'system', id: 'test' }, subject: 'x', data: {}, occurredAt: new Date().toISOString() }));
  await assert.rejects(trust.ledger.append(scope, { type: 'test.entry', actor: { kind: 'system', id: 'test' }, subject: 'x', data: {}, occurredAt: new Date().toISOString() }), { code: 'integrity_failed' });
  await pause(200);
  const page = await trust.ledger.read(platformScope(), { limit: 100 });
  assert.ok(page.records.some(({ body }) => body['type'] === 'trust.ledger.damaged' && body['subject'] === 'ledger:tenant/demo-shop'));
  assert.ok(world.log.some(({ event }) => event === 'trust.ledger.damaged'));
  assert.equal(world.server.counters().unreportedLedgerRefusals, 0);
  assert.ok(world.server.counters().damagedLedgers >= 1);
});

test('the deployment\'s switch stops every tenant at once', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  const session = await world.session('demo-shop', token);
  await world.server.modules.mode.set({ mode: 'stopped', by: { kind: 'staff', id: 'platform:op-1' }, reason: 'drill' });
  const answer = await world.say('demo-shop', session, 'hello', { token });
  assert.deepEqual([answer.json.status, answer.json.error.code], ['refused', 'unavailable']);
});

test('a server in production starts on its own keys only: the development key of the packs is refused', async (t) => {
  const [directory, remove] = folder();
  t.after(remove);
  const file = (name: string, value: unknown): string => {
    writeFileSync(join(directory, name), JSON.stringify(value));
    return join(directory, name);
  };
  const signing = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-1' });
  const publisher = cryptoRegistry.exportPublicKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'publisher-1' }).publicKey);
  const { DEVELOPMENT_KEYS } = await import('@ameen/packs');
  const routes = file('routes.json', { providers: { main: { kind: 'openai-compatible', endpoint: 'https://model.example/v1', credentialRef: 'env:MODEL_KEY' } }, routes: [{ id: 'main', provider: 'main', model: 'some-model', tier: 'small', price: { input: '1', output: '1' } }], tasks: { classify: ['small'] } });
  const log: { event: string; fields: LogFields }[] = [];
  const start = (keys: unknown, environment: Record<string, string>) => startServer({
    config: { environment: 'production', store: { kind: 'sqlite', path: join(directory, 'store.db') }, model: { provider: 'main', routesPath: routes }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, keys: { wrappingKeyRef: 'env:WRAPPING_KEY' }, packs: { directory: join(ROOT, 'packs'), trustedKeysPath: file('keys.json', keys) }, server: { port: 0, trustedProxies: ['none'], readerSocket: join(directory, 'reader.sock') } },
    hooks: PACK_HOOKS, environment, log: (_level, event, fields = {}) => void log.push({ event, fields }),
  });
  const environment = { SIGNING_KEY: JSON.stringify([cryptoRegistry.exportPrivateKey(signing.privateKey)]), WRAPPING_KEY: `w1:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`, MODEL_KEY: 'x' };
  await assert.rejects(start([publisher], {}), { code: 'credential_missing' });
  // What the store keeps is sealed: without the key that wraps the keys of the tenants there is no store, and a value that is no key is not repeated.
  await assert.rejects(start([publisher], { ...environment, WRAPPING_KEY: '' }), { code: 'credential_missing' });
  await assert.rejects(start([publisher], { ...environment, WRAPPING_KEY: 'w1:not-a-key-at-all' }), (error: Error) => !error.message.includes('not-a-key') && /wrapping key/.test(error.message));
  await assert.rejects(start([publisher], { ...environment, SIGNING_KEY: 'not a key' }), (error: Error) => !error.message.includes('not a key') && /signing key/.test(error.message));
  await assert.rejects(start(DEVELOPMENT_KEYS.map(({ alg, kid, spki }) => ({ alg, kid, spki })), environment), /development key/);
  await assert.rejects(start([publisher], environment), { code: 'signature_invalid' });
});

test('what the signature of a pack did not show is on record, and a customer\'s token is exchanged at the operator\'s token service with a secret by reference', async (t) => {
  const [directory, remove] = folder();
  const settingsPath = join(directory, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ tokenServices: { main: { tokenEndpoint: 'https://93.184.215.14/token', clientId: 'ameen', clientSecretRef: 'env:EXCHANGE_SECRET', audiences: ['orders'] } } }));
  const asked: string[] = [];
  const transport = async (request: TransportRequest): Promise<TransportReply> => {
    asked.push(String(request.body));
    return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"access_token":"for-orders","issued_token_type":"urn:ietf:params:oauth:token-type:access_token","token_type":"Bearer","expires_in":60}') };
  };
  const world = await worldOf(t, { tenants: [], config: { server: { settingsPath } }, server: { transport, environment: { EXCHANGE_SECRET: 'the-secret' } } });
  t.after(remove);
  const { modules } = world.server;
  const loaded = (await modules.trust.ledger.read(platformScope(), { limit: 100 })).records.filter(({ body }) => body['type'] === 'packs.signature.notice');
  assert.equal(loaded.length, modules.packs.filter(({ signature }) => signature.notices.length > 0).length);
  assert.ok(loaded.length > 0);

  const { scope, admin } = await seedDemoTenant(modules, { tenant: 'demo-shop', pack: 'generic', signIn: world.signIn });
  const tenant = (await modules.store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant;
  assert.ok(tenant);
  await withTenant(tenant, async () => {
    await modules.identity.exchanges.configure(scope, { audience: 'orders', exchanger: 'token-service', settings: { service: 'main' }, by: admin });
    const token = world.token('demo-shop', 'cust-1');
    const customer = await modules.identity.authenticate(scope, { kind: 'bearer', token: new SecretValue(token) });
    const credential = await modules.identity.exchangeCustomerToken(scope, customer, 'orders');
    assert.equal(credential.token.reveal(), 'for-orders');
    assert.ok(asked.length === 1 && asked[0]?.includes(encodeURIComponent(token)));
  });
});

test('two demo tenants of one server: work for one is never done in the flow of the other', async (t) => {
  const world = await worldOf(t, { tenants: ['demo-shop', 'demo-clinic'] });
  const sign = createDemoSignIn();
  assert.notEqual(sign.token('demo-shop', 'x'), world.token('demo-shop', 'x'));
  const both = await Promise.all(['demo-shop', 'demo-clinic'].map(async (tenant) => {
    const token = world.token(tenant, 'cust-1');
    const session = await world.session(tenant, token);
    return world.say(tenant, session, 'where is my order DS-20417?', { token });
  }));
  assert.deepEqual(both.map(({ json }) => json.status), ['answered', 'answered']);
  const tenant = (await world.server.modules.store.platform.tenants.get(platformScope(), 'demo-shop' as TenantId))?.tenant;
  assert.ok(tenant);
  await assert.rejects(async () => withTenant(tenant, () => world.server.modules.trust.ledger.read(tenantScope('demo-clinic'), {})), { code: 'tenant_scope_violation' });
  assert.equal((await send(world.server.address, 'demo-clinic.localhost', '/readyz')).status, 200);
});

test('a proxy may keep a connection for as long as the operator says, and by default for five seconds', async (t) => {
  const kept = async (server: Record<string, unknown>): Promise<readonly [said: string, answers: number]> => {
    const world = await worldOf(t, { tenants: [], config: { server } });
    const socket = connect(world.server.address.port, '127.0.0.1');
    let heard = '';
    socket.on('data', (data) => (heard += String(data))).on('error', () => undefined);
    const ask = () => void (socket.writable && socket.write('GET /livez HTTP/1.1\r\nHost: any\r\n\r\n'));
    ask();
    await pause(3500);
    ask();
    await pause(500);
    socket.destroy();
    return [/^keep-alive: (.+)$/im.exec(heard)?.[1]?.trim() ?? '', heard.split('HTTP/1.1 200').length - 1];
  };
  const [long, short, usual] = await Promise.all([kept({ keepAliveMs: 245_000 }), kept({ keepAliveMs: 1000 }), kept({})]);
  assert.deepEqual(long, ['timeout=245', 2]);
  assert.deepEqual(short, ['timeout=1', 1]);
  assert.equal(usual[0], 'timeout=5');
});
