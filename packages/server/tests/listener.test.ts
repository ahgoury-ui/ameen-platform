/** The front of the server on a real port, with an entrance the test controls: what clients that vanish, dawdle or crowd do to everybody else. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createWebChannel } from '@ameen/channels';
import { safeTelemetry, createIdGenerator, systemClock, tenantScope, type Tenant, type TurnEvent } from '@ameen/kernel';
import type { Api } from '../src/http/api.js';
import type { Arrival, Visit } from '../src/http/enter.js';
import { createListener, type Listener, type ListenerOptions } from '../src/http/listener.js';
import { createStreams } from '../src/http/stream.js';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Front {
  readonly listener: Listener;
  /** Sends these bytes and gives the connection, and whatever comes back. */
  open(host: string, body: string, length?: number, path?: string): Promise<{ socket: Socket; answer: Promise<string> }>;
}

async function front(t: TestContext, options: { readonly admitMs?: number; readonly api?: Partial<Api>; readonly more?: Partial<ListenerOptions> } = {}): Promise<Front> {
  const arrivalAt = (host: string): Arrival => ({ address: '127.0.0.1', receivedAt: '2026-12-25T00:00:00.000Z', tenant: { id: host, status: 'active' } as unknown as Tenant, scope: tenantScope(host), settings: { origins: [], limits: {} }, limits: { requestBytes: 65_536, tenantRequestsPerMinute: 1e6, customerRequestsPerMinute: 1e6 }, cors: {} });
  const listener = createListener({
    entrance: {
      arrive: async (request) => arrivalAt(request.headers.host ?? ''),
      admit: async (_request, arrival) => (await pause(options.admitMs ?? 0), arrival as Visit),
      arriveForStaff: async () => Promise.reject(new Error('not here')), admitStaff: async () => Promise.reject(new Error('not here')), arriveAtHost: async () => Promise.reject(new Error('not here')),
    },
    admin: { owns: () => false, open: () => false, serve: async () => undefined },
    whatsapp: { owns: () => false, serve: async () => undefined },
    trials: { owns: () => false, serve: async () => undefined },
    calls: { owns: () => false, serve: async () => undefined },
    voice: { isOn: async () => false } as unknown as ListenerOptions['voice'],
    api: { chat: async () => ({ ok: true }), ...options.api } as unknown as Api,
    assets: { ready: false, serve: () => false, page: () => undefined }, streams: createStreams(), channel: createWebChannel(), openapi: '{}',
    ids: createIdGenerator({ clock: systemClock }), log: () => undefined, telemetry: safeTelemetry(), ready: async () => true, maxInFlight: 1000, maxPerTenant: 250, ...options.more,
  });
  const server = createServer((request, response) => listener.handle(request, response));
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  return {
    listener,
    async open(host, body, length = Buffer.byteLength(body), path = '/v1/chat') {
      const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
      let text = '';
      socket.on('data', (part) => (text += part.toString()));
      socket.on('error', () => undefined);
      const answer = new Promise<string>((resolve) => void socket.once('close', () => resolve(text)));
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(`POST ${path} HTTP/1.1\r\nhost: ${host}\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: ${length}\r\n\r\n${body}`);
      return { socket, answer };
    },
  };
}

async function settled({ listener }: Front, within = 2000): Promise<number> {
  for (const end = Date.now() + within; listener.inFlight() > 0 && Date.now() < end; ) await pause(10);
  return listener.inFlight();
}

for (const [name, body, length] of [['part of the body', '{"a"', 500], ['the whole body', '{}', 2], ['no body at all', '', 500]] as const) {
  test(`a client that sends ${name} and is gone before it was let in leaves nothing behind`, async (t) => {
    const place = await front(t, { admitMs: 100 });
    for (let n = 0; n < 5; n += 1) {
      const { socket } = await place.open('tenant-a', body, length);
      await pause(10);
      socket.destroy();
    }
    assert.ok(place.listener.inFlight() > 0, 'the clients left while they were let in');
    assert.equal(await settled(place), 0);
    const ended = await Promise.race([place.listener.idle().then(() => true), pause(1000).then(() => false)]);
    assert.equal(ended, true, 'a stop has nothing to wait for');
  });
}

test('a client that leaves in the middle of its body, or of a stream, leaves nothing behind', async (t) => {
  async function* events(): AsyncGenerator<TurnEvent> {
    for (let n = 0; n < 20; n += 1) {
      await pause(10);
      yield { kind: 'text_delta', turnId: 'turn-1', text: 'x'.repeat(200_000) };
    }
  }
  const place = await front(t, { api: { stream: async () => events() } });
  const half = await place.open('tenant-a', '{"a"', 500);
  await pause(30);
  half.socket.destroy();
  assert.equal(await settled(place), 0);
  const gone = await place.open('tenant-a', '{}', 2, '/v1/chat/stream');
  await pause(30);
  gone.socket.destroy();
  // One that stays and reads nothing holds up no place either.
  const slow = await place.open('tenant-a', '{}', 2, '/v1/chat/stream');
  slow.socket.pause();
  await pause(30);
  assert.equal(await settled(place), 0);
});

test('a body that does not come is given up long before the server\'s own limit', async (t) => {
  const place = await front(t, { more: { bodyMs: 150 } });
  const { answer } = await place.open('tenant-a', '{"a"', 500);
  const started = Date.now();
  const text = await answer;
  assert.match(text, /^HTTP\/1\.1 408 /);
  assert.match(text, /"code":"timeout"/);
  assert.ok(Date.now() - started < 2000);
  assert.equal(await settled(place), 0);
});

test('one tenant cannot take every place: at its share it is told to wait, and another tenant is served', async (t) => {
  const place = await front(t, { more: { maxInFlight: 20, maxPerTenant: 5, bodyMs: 1000 } });
  const slow = await Promise.all(Array.from({ length: 12 }, () => place.open('tenant-a', '{"a"', 500)));
  await pause(100);
  assert.equal(place.listener.inFlight(), 5);
  const other = await place.open('tenant-b', '{}');
  assert.match(await other.answer, /^HTTP\/1\.1 200 /);
  assert.match(await (await place.open('tenant-a', '{}')).answer, /^HTTP\/1\.1 503 [^]*retry-after: 1/i);
  await Promise.all(slow.map(({ answer }) => answer));
  assert.match(await (await place.open('tenant-a', '{}')).answer, /^HTTP\/1\.1 200 /, 'its places are free again');
});
