/**
 * The acceptance items again, against a real HTTP listener on the loopback address, through the
 * runtime's own HTTP client. Loopback is a private destination: the guard lets the gateway reach
 * it only through an entry the operator gives when the guard is built, which is how these tests
 * reach it. Nothing a tenant can store adds such an entry.
 */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import type { ActionOutcome, JsonObject, JsonValue } from '@ameen/kernel';
import { createNodeTransport } from '../src/index.js';
import { CARD, CONNECTOR, EMAIL, HOTEL, LOOKUP_BINDING, NATIONAL_ID, REFUND_BINDING, SHOP, bench, everythingKept, tokenOf, type Bench } from './fakes.js';
import { LOOKUP_BY_TOOL, LOOKUP_TOOL, REFUND_TOOL, TOOLS } from './tool-server.js';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly host: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

interface Listener {
  readonly port: number;
  readonly seen: Seen[];
  readonly refunds: Set<string>;
}

/** The order system as a real server. Listens on a port the system picks; closed when the test ends. */
async function listen(t: TestContext): Promise<Listener> {
  const seen: Seen[] = [];
  const refunds = new Set<string>();
  const server: Server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      const body = Buffer.concat(parts).toString('utf8');
      const url = request.url ?? '';
      seen.push({ method: request.method ?? '', url, host: request.headers.host ?? '', headers: request.headers, body });
      const send = (status: number, value: JsonValue, headers: Record<string, string> = {}): void => void response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
      if (request.method === 'GET' && url.startsWith('/api/orders/o-1?')) return send(200, { id: 'o-1', status: 'paid', total: '120.00', customer: { id: 'cust-7', email: EMAIL, card: CARD, nationalId: NATIONAL_ID }, lines: [] });
      if (request.method === 'GET' && url.startsWith('/api/orders/o-302?')) return send(302, { moved: true }, { location: '/api/orders/o-1?customer=cust-7' });
      if (request.method === 'GET' && url.startsWith('/api/orders/o-9000?')) return send(200, { blob: 'x'.repeat(600_000) });
      if (request.method === 'POST' && url === '/api/orders/o-1/refunds') {
        refunds.add(String(request.headers['idempotency-key']));
        return send(201, { refundId: `rf-${refunds.size}`, total: (JSON.parse(body) as JsonObject)['total'] ?? null, card: CARD });
      }
      return send(404, { error: `nothing here for ${CARD}` });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => void server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, seen, refunds };
}

async function wired(listener: Listener, allow: Parameters<typeof bench>[0] = {}, location = `http://127.0.0.1:${listener.port}/api`): Promise<Bench> {
  const made = bench({ transport: createNodeTransport(), ...allow });
  await made.installConnector({ ...CONNECTOR, location });
  await made.installBinding(LOOKUP_BINDING);
  await made.installBinding(REFUND_BINDING);
  return made;
}

const failedWith = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);

test('a real listener on a private address is refused unless the operator permitted exactly that origin', async (t) => {
  const listener = await listen(t);
  const made = await wired(listener);
  assert.equal(failedWith(await made.request()), 'forbidden');

  // Nothing a tenant stores is an entry: not a setting of the connector, not a setting of the binding.
  const withSettings = bench({ transport: createNodeTransport() });
  const origin = `http://127.0.0.1:${listener.port}`;
  await withSettings.installConnector({ ...CONNECTOR, location: `${origin}/api`, settings: { ...CONNECTOR.settings, allow: [{ origin }], allowPrivate: true, outbound: { allow: [origin] } } });
  await withSettings.installBinding({ ...LOOKUP_BINDING, settings: { allow: [{ origin }] } });
  assert.equal(failedWith(await withSettings.request()), 'forbidden');

  // An entry for another port, or for another tenant, is not an entry for this.
  const otherPort = await wired(listener, { allow: [{ origin: `http://127.0.0.1:${listener.port === 65_535 ? 1024 : listener.port + 1}` }] });
  assert.equal(failedWith(await otherPort.request()), 'forbidden');
  const otherTenant = await wired(listener, { allow: [{ origin, tenants: [HOTEL] }] });
  assert.equal(failedWith(await otherTenant.request()), 'forbidden');
  assert.deepEqual(listener.seen, [], 'the listener never heard from any of them');
});

test('against a real listener: a read, a confirmed write, and a second answer that does not execute again', async (t) => {
  const listener = await listen(t);
  const made = await wired(listener, { allow: [{ origin: `http://127.0.0.1:${listener.port}`, tenants: [SHOP] }] });
  const outcomes: ActionOutcome[] = [];

  const read = await made.request();
  outcomes.push(read);
  assert.equal(read.status, 'executed');
  assert.deepEqual(((read as { result: JsonObject }).result['customer'] as JsonObject), { id: 'cust-7', email: '[redacted]', card: '****1111' });
  assert.deepEqual([listener.seen[0]?.method, listener.seen[0]?.url, listener.seen[0]?.headers.authorization], ['GET', '/api/orders/o-1?customer=cust-7', 'Bearer orders-system-credential-1']);

  const asked = await made.request({ actionId: 'orders.refund', args: { orderId: 'o-1', total: '120.00' } });
  assert.equal(listener.seen.length, 1, 'nothing is sent before the answer');
  const wrong = await made.confirm(tokenOf(asked), { sessionId: 'sess-2' });
  assert.equal(failedWith(wrong), 'confirmation_invalid');
  assert.equal(listener.seen.length, 1);

  const first = await made.confirm(tokenOf(asked));
  const second = await made.confirm(tokenOf(asked), { turnId: 'turn-3' });
  outcomes.push(asked, wrong, first, second);
  assert.equal(first.status, 'executed');
  assert.deepEqual((first as { result: JsonValue }).result, { refundId: 'rf-1', refunded: '120.00' });
  assert.deepEqual(second, first);
  assert.equal(listener.seen.filter((request) => request.method === 'POST').length, 1, 'the listener received the write once');
  assert.deepEqual(JSON.parse(listener.seen[1]?.body ?? '{}'), { total: '120.00', reason: 'refund of o-1 for cust-7' });
  assert.equal(listener.refunds.size, 1);

  // An error answer that carries the card, and everything that was kept or returned.
  outcomes.push(await made.request({ args: { orderId: 'o-404' } }));
  const kept = everythingKept(made, outcomes);
  for (const secret of [CARD, EMAIL, NATIONAL_ID, 'orders-system-credential-1']) assert.equal(kept.includes(secret), false, secret);
});

test('a real redirect is not followed and a real answer over the bound is cut off', async (t) => {
  const listener = await listen(t);
  const made = await wired(listener, { allow: [{ origin: `http://127.0.0.1:${listener.port}` }] });

  assert.equal(failedWith(await made.request({ args: { orderId: 'o-302' } })), 'unavailable');
  // The retries of a read each got the redirect; none of them went where it pointed.
  assert.ok(listener.seen.length >= 1 && listener.seen.every((request) => request.url.startsWith('/api/orders/o-302?')), JSON.stringify(listener.seen.map((request) => request.url)));

  assert.equal(failedWith(await made.request({ args: { orderId: 'o-9000' } })), 'unavailable');
});

test('the transport itself stops reading at the bound, follows nothing and stops when told to', async (t) => {
  const listener = await listen(t);
  const transport = createNodeTransport();
  const base = { address: '127.0.0.1', family: 4, method: 'GET', headers: {}, signal: new AbortController().signal } as const;
  const url = (order: string): string => `http://127.0.0.1:${listener.port}/api/orders/${order}?customer=cust-7`;

  // It says which status the answer it gave up on had: a write that was taken is taken, however long its answer.
  await assert.rejects(transport({ ...base, url: url('o-9000'), maxResponseBytes: 1000 }), (error: { code?: string; details?: { status?: number } }) => error.code === 'unavailable' && error.details?.status === 200);
  const moved = await transport({ ...base, url: url('o-302'), maxResponseBytes: 1000 });
  assert.deepEqual([moved.status, moved.headers['location'], listener.seen.length], [302, '/api/orders/o-1?customer=cust-7', 2], 'the redirect is handed back as it is');
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(transport({ ...base, url: url('o-1'), maxResponseBytes: 1000, signal: stop.signal }), { code: 'timeout' });
  assert.equal(listener.seen.length, 2, 'a request that was stopped never arrived');
});

test('the connection goes to the pinned address, whatever the name would resolve to later', async (t) => {
  const listener = await listen(t);
  // The name exists only in the resolver the guard was given. The runtime could not find it: the request can arrive only if the pinned address is used.
  const name = 'orders.pinned-name.invalid';
  const made = await wired(listener, { allow: [{ origin: `http://${name}:${listener.port}` }], hosts: { [name]: [{ address: '127.0.0.1', family: 4 }] } }, `http://${name}:${listener.port}/api`);

  const outcome = await made.request();
  assert.equal(outcome.status, 'executed');
  assert.deepEqual(made.resolved, [name]);
  assert.equal(listener.seen[0]?.host, `${name}:${listener.port}`, 'the system is still addressed by its name');
});

test('the answer of a tool is taken from a stream that never ends, over a real connection', async (t) => {
  let open = 0;
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (part: Buffer) => (body += part.toString('utf8')));
    request.on('end', () => {
      if (request.method === 'DELETE') return void response.writeHead(204).end();
      const { method, id } = JSON.parse(body) as { method: string; id?: number };
      if (id === undefined) return void response.writeHead(202).end();
      const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'm', version: '1' } } : method === 'tools/list' ? { tools: [LOOKUP_TOOL, REFUND_TOOL] } : { content: [], structuredContent: { id: 'o-1' } };
      open += 1;
      response.on('close', () => (open -= 1));
      response.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' });
      const text = `: hello\n\nid: 1\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`;
      // In two parts, with the line between them in the middle of a word; and then nothing more, ever.
      response.write(text.slice(0, 40));
      setTimeout(() => response.write(text.slice(40)), 5);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => void (server.closeAllConnections(), server.close(() => resolve()))));
  const { port } = server.address() as AddressInfo;
  const made = bench({ transport: createNodeTransport(), allow: [{ origin: `http://127.0.0.1:${port}` }] });
  await made.installConnector({ ...TOOLS, location: `http://127.0.0.1:${port}/mcp` });
  await made.installBinding(LOOKUP_BY_TOOL);
  const outcome = await made.request();
  assert.deepEqual(outcome.status === 'executed' && outcome.result, { id: 'o-1' });
  for (let waited = 0; open > 0 && waited < 100; waited += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(open, 0, 'no connection is left open');
});
