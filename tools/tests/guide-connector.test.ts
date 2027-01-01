/**
 * The guide "Write a connector": its example holds what every connector has to hold, as the built-in
 * one for REST does, and answers a customer of a server that was given it as the guide says.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { BINDING_KIND, CONNECTOR_KIND, createNodeTransport, createOutbound, createRestAdapter, type Transport } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, SecretValue, cryptoRegistry, tenantScope, withTenant, platformScope, type ConnectorAdapter, type JsonObject, type SecretsPort, type Tenant } from '@ameen/kernel';
import { createStockroomConnector } from '../../docs/examples/connector/stockroom.js';
import { seedDemoTenant } from '../lib/demo.mjs';
import { holdsTheConnectorPort, type MadeUpSystem, type Mood } from './connector-port.js';
import { repoRoot } from './helpers.js';
import { worldOf } from './server-helpers.js';

const SECRET = 'a-made-up-key-of-the-stockroom-01';
const SAYS = 'ask for Bob at the back door';
const scope = tenantScope('demo-shop');
const example = (name: string): JsonObject => JSON.parse(readFileSync(join(repoRoot, 'docs/examples/connector', name), 'utf8')) as JsonObject;
const secrets: SecretsPort = { resolve: async (_scope, ref) => (ref === 'env:demo-shop_STOCKROOM' ? new SecretValue(SECRET) : Promise.reject(new PlatformError(ErrorCodes.CREDENTIAL_MISSING))) };

interface Running extends MadeUpSystem {
  readonly url: string;
}

const readAll = async (request: IncomingMessage): Promise<string> => {
  let body = '';
  for await (const part of request) body += String(part);
  return body;
};

/** A system on this machine. `speaks` makes its answer: whether the request is good and changes something under which key, and the words of a yes. */
async function system(t: TestContext, speaks: (request: IncomingMessage, body: string) => { readonly good: boolean; readonly key?: string; readonly yes: string }): Promise<Running> {
  let mood: Mood = 'well';
  let arrived = 0;
  const done = new Set<string>();
  const server = createServer((request, response) => void readAll(request).then((body) => {
    if (request.method === 'GET' && request.url === '/ask') return response.writeHead(200).end('here=yes');
    arrived += 1;
    const { good, key, yes } = speaks(request, body);
    if (mood === 'silent') return undefined;
    if (!good || mood === 'refuses') return response.writeHead(good ? 409 : 401).end(SAYS);
    if (mood === 'breaks') return response.writeHead(500).end(SAYS);
    if (key !== undefined) done.add(key);
    return response.writeHead(200).end(mood === 'mumbles' ? `?? ${SAYS}` : yes);
  }));
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, next: (to) => (mood = to), arrived: () => arrived, changes: () => done.size, says: SAYS };
}

/** The stockroom the example speaks to. */
const stockroom = (t: TestContext): Promise<Running> => system(t, (request, body) => {
  const key = cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: 'stockroom', bytes: new TextEncoder().encode(SECRET) });
  const form = new URLSearchParams(body);
  const moves = form.get('do') === 'move';
  return {
    good: request.headers['x-signature'] === cryptoRegistry.mac(key, body).value && form.get('customer') === 'cust-1', ...(moves ? { key: form.get('request') ?? '' } : {}),
    yes: `parcel=${form.get('parcel') ?? ''}\nshelf=${moves ? (form.get('shelf') ?? '') : 'B-12'}\n${moves ? '' : 'mobile=+00 000 000 417\n'}`,
  };
});

const outboundTo = (url: string) => createOutbound({ transport: createNodeTransport(), allow: [{ origin: url }] });

test('the connector of the guide holds what every connector has to hold', async (t) => {
  const there = await stockroom(t);
  await holdsTheConnectorPort({
    adapter: createStockroomConnector({ outbound: outboundTo(there.url), secrets, now: () => Date.now() }), scope, secret: SECRET, closed: 'http://127.0.0.1:1/ask', system: there,
    connector: { ...example('connection.json'), location: `${there.url}/ask` } as never,
    read: { operation: 'find', params: { customer: 'cust-1', parcel: 'DS-20417' }, gives: /B-12/ }, write: { operation: 'move', params: { customer: 'cust-1', parcel: 'DS-20417', shelf: 'C-1' } },
  });
});

test('the built-in connector for REST holds it as well, so it asks for nothing that only the example does', async (t) => {
  const there = await system(t, (request) => ({ good: request.headers.authorization === `Bearer ${SECRET}`, ...(request.method === 'POST' ? { key: String(request.headers['idempotency-key']) } : {}), yes: '{"shelf":"B-12"}' }));
  await holdsTheConnectorPort({
    adapter: createRestAdapter({ outbound: outboundTo(there.url), secrets, clock: { now: () => Date.now() }, maxResponseBytes: 65_536 }), scope, secret: SECRET, closed: 'http://127.0.0.1:1/ask', system: there,
    connector: { ...example('connection.json'), kind: 'rest', location: there.url, settings: { healthPath: '/ask', operations: { find: { method: 'GET', path: '/parcels' }, move: { method: 'POST', path: '/parcels', idempotencyHeader: 'idempotency-key' } } } } as never,
    read: { operation: 'find', params: {}, gives: /B-12/ }, write: { operation: 'move', params: {} },
  });
});

test('a server that is given the connector uses it once two people agreed, and the customer reads what the guide says', async (t) => {
  const there = await stockroom(t);
  // The address of the guide is public, and nobody has it: what is sent there goes to the made-up system.
  const sent: string[] = [];
  const node = createNodeTransport();
  const transport: Transport = (request) => {
    sent.push(request.url);
    return node({ ...request, url: request.url.replace('https://93.184.215.14', there.url), address: '127.0.0.1', family: 4 });
  };
  const world = await worldOf(t, { tenants: [], server: { transport, environment: { 'demo-shop_STOCKROOM': SECRET }, settings: { tenantSecretPrefixes: { env: '{tenant}_' } }, connectors: ({ outbound, secrets: own, clock }) => [createStockroomConnector({ outbound, secrets: own, now: () => clock.now() })] } });
  const { modules } = world.server;
  const { alice, bob } = await seedDemoTenant(modules, { tenant: 'demo-shop', pack: 'generic', signIn: world.signIn });
  const tenant = (await modules.store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant as Tenant;
  await withTenant(tenant, async () => {
    const agree = async (kind: string, payload: JsonObject): Promise<void> => {
      const change = await modules.policy.approvals.submit(scope, { kind, payload, reason: 'connect', maker: alice });
      await modules.policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
      await modules.policy.approvals.apply(scope, change.id, { by: alice });
    };
    await agree(CONNECTOR_KIND, (await modules.gateway.connectors.propose(scope, { ...example('connection.json'), location: 'https://93.184.215.14/ask' } as never, alice)).payload);
    await agree(BINDING_KIND, (await modules.gateway.bindings.propose(scope, example('binding.json') as never, alice)).payload);
  });
  const token = world.token('demo-shop', 'cust-1');
  const answer = (await world.say('demo-shop', await world.session('demo-shop', token), 'where is my order DS-20417', { token })).json;
  const card = (answer.ui as readonly { readonly fallbackText: string }[])[0]?.fallbackText ?? '';
  assert.equal(card, 'Track order\nOrder: DS-20417\nState: on shelf B-12\nMobile: ****17', JSON.stringify(answer));
  assert.doesNotMatch(JSON.stringify(answer), /000 417/);
  assert.equal(sent.length, 1);
  assert.deepEqual(await world.outcomes('demo-shop', 'orders.track_order'), ['executed']);
});

test('a kind that the platform has, or that is given twice, stops the start', async (t) => {
  const named = (kind: string): ConnectorAdapter => ({ kind, supportsWrite: false, health: () => assert.fail(), discover: () => assert.fail(), invoke: () => assert.fail() });
  for (const kinds of [...['rest', 'mcp', 'postgres', 'sqlserver', 'csv', 'excel'].map((kind) => [kind]), ['own', 'own']]) await assert.rejects(worldOf(t, { tenants: [], server: { connectors: () => kinds.map(named) } }), /is there already/, kinds.join());
});

test('the program of the guide that starts the server is one that Node.js can read, and starts', async (t) => {
  const child = spawn(process.execPath, ['docs/examples/connector/start.ts'], { cwd: repoRoot, env: { ...process.env, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let said = '';
  await new Promise<void>((resolve, reject) => {
    for (const from of [child.stdout, child.stderr]) from.on('data', (part: Buffer) => {
      said += String(part);
      if (said.includes('server.started')) resolve();
    });
    child.once('exit', () => reject(new Error(said.slice(0, 2000))));
  });
});
