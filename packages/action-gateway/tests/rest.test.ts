/**
 * The REST connector: where a value goes decides how it is encoded, and no value can change
 * anything but its own place. What a system says in an error is never repeated.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionOutcome, type ConnectorDef, type JsonObject } from '@ameen/kernel';
import { buildRequest, readOperations } from '../src/connectors/rest-request.js';
import { createOutbound, createRestAdapter } from '../src/index.js';
import { CONNECTOR, LOOKUP, LOOKUP_BINDING, SHOP, bench, reply } from './fakes.js';

const invalid = { code: 'validation_failed' } as const;
const connector = (operations: JsonObject, more: Partial<ConnectorDef> = {}): ConnectorDef => ({ ...CONNECTOR, settings: { operations }, ...more });
const OPERATIONS = { get: { method: 'GET', path: '/orders/{orderId}/lines/{line}' }, search: { method: 'POST', path: '/search', access: 'read', headers: ['x-trace'] }, update: { method: 'PUT', path: '/orders/{orderId}', idempotencyHeader: 'x-request-id' } };
const build = (name: string, params: JsonObject, key?: string): ReturnType<typeof buildRequest> => {
  const def = connector(OPERATIONS);
  const operation = readOperations(def).get(name);
  if (!operation) throw new Error('no such operation');
  return buildRequest(def, operation, params, key);
};

test('a path value fills one segment, a query value one parameter, and the host is the connector\'s alone', () => {
  const request = build('get', { path: { orderId: 'o-1/../../admin?x=1#y', line: 'a b%2F' }, query: { 'filter[state]': 'open&admin=true', tag: ['a', 'b'], n: 5, ok: true } });
  const url = new URL(request.url);
  assert.equal(url.origin, 'https://orders.demo-shop.example');
  assert.equal(url.pathname, '/api/orders/o-1%2F..%2F..%2Fadmin%3Fx%3D1%23y/lines/a%20b%252F');
  assert.deepEqual([...url.searchParams.entries()], [['filter[state]', 'open&admin=true'], ['tag', 'a'], ['tag', 'b'], ['n', '5'], ['ok', 'true']]);
  assert.deepEqual([request.method, request.body, request.headers], ['GET', undefined, { accept: 'application/json' }]);

  for (const [what, params] of [
    ['a path value that is only dots', { path: { orderId: '..', line: '1' } }],
    ['a path value that is one dot', { path: { orderId: '.', line: '1' } }],
    ['a missing path value', { path: { orderId: 'o-1' } }],
    ['an empty path value', { path: { orderId: '', line: '1' } }],
    ['a path value nobody declared', { path: { orderId: 'o-1', line: '1', extra: 'x' } }],
    ['a path value that is a list', { path: { orderId: ['o-1'], line: '1' } }],
    ['a control character', { path: { orderId: 'o-1\r\nHost: evil', line: '1' } }],
    ['a query name with a line break', { path: { orderId: 'o-1', line: '1' }, query: { 'a\r\nb': 'x' } }],
    ['a query value that is an object', { path: { orderId: 'o-1', line: '1' }, query: { a: { b: 1 } } }],
    ['a body on a GET', { path: { orderId: 'o-1', line: '1' }, body: { x: 1 } }],
    ['a section nobody knows', { path: { orderId: 'o-1', line: '1' }, url: 'https://evil.example/' }],
    ['a section that is not an object', { path: 'o-1' }],
  ] as const) {
    assert.throws(() => build('get', params as unknown as JsonObject), invalid, what);
  }
});

test('a call sets only the headers its operation declares, and never one that says where a request goes or who sends it', () => {
  const request = build('search', { headers: { 'X-Trace': 'abc-123' }, body: { text: 'shoes', nested: { n: 1 } } });
  assert.deepEqual(request.headers, { accept: 'application/json', 'x-trace': 'abc-123', 'content-type': 'application/json' });
  assert.equal(request.body, '{"text":"shoes","nested":{"n":1}}');
  assert.equal('idempotency-key' in request.headers, false, 'an operation that reads carries no key');

  for (const headers of [{ authorization: 'Bearer x' }, { host: 'evil.example' }, { 'x-other': 'y' }, { 'x-trace': 'a\r\nb: c' }, { 'x-trace': 7 }, { 'x-trace': '' }]) assert.throws(() => build('search', { headers } as unknown as JsonObject), invalid, JSON.stringify(headers));

  const write = build('update', { path: { orderId: 'o-1' }, body: { state: 'held' } }, 'ameen-key-1');
  assert.equal(write.headers['x-request-id'], 'ameen-key-1', 'a write carries its key in the header the operation names');
});

const OTHER_THAN_ASKED = ['x-http-method-override', 'x-http-method', 'http-method', 'x-method-override', 'x-method', 'x-original-url', 'x-original-host', 'x-rewrite-url', 'forwarded', 'x-forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-prefix', 'x-forwarded-user', 'x-real-ip', 'x-client-ip', 'true-client-ip', 'cf-connecting-ip', 'x-remote-user', 'x-host', 'x-http-host-override', 'via', 'proxy-connection', 'sec-fetch-site', 'keep-alive', 'origin', 'referer'];

test('nothing that a system takes for another method, address or sender is declared or sent', () => {
  for (const header of OTHER_THAN_ASKED) {
    // Such an operation cannot be used, and takes none of the others with it.
    for (const declares of [{ headers: [header] }, { idempotencyHeader: header }]) {
      const refused: string[] = [];
      assert.deepEqual([[...readOperations(connector({ x: { method: 'POST', path: '/a', ...declares }, y: { method: 'GET', path: '/b' } }), (name) => refused.push(name)).keys()], refused], [['y'], ['x']], header);
    }
  }
  for (const header of ['x-trace', 'x-payment-method', 'x-request-id', 'x-origin-branch', 'x-secondary']) assert.ok(readOperations(connector({ x: { method: 'POST', path: '/a', headers: [header] } })), header);
  for (const name of ['_method', '_METHOD', '_http_method', 'x-http-method-override', 'X-HTTP-Method', 'http_method_override', '$httpMethod', 'methodOverride']) {
    assert.throws(() => build('search', { query: { [name]: 'DELETE' } }), invalid, name);
    assert.throws(() => build('search', { body: { [name]: 'DELETE', text: 'x' } }), invalid, name);
  }
  assert.match(build('search', { query: { method: 'courier', paymentMethod: 'card' }, body: { method: 'courier', of: { _method: 'x' } } }).url, /method=courier&paymentMethod=card$/);
});

test('operations that cannot be read are not operations', () => {
  const bad: readonly JsonObject[] = [
    { x: { method: 'TRACE', path: '/a' } }, { x: { method: 'GET', path: 'a' } }, { x: { method: 'GET', path: '/a/../b' } }, { x: { method: 'GET', path: '/a/./b' } }, { x: { method: 'GET', path: '/a?b=1' } }, { x: { method: 'GET', path: '/a b' } }, { x: { method: 'GET', path: '//evil.example/a' } },
    { x: { method: 'GET', path: '/a', access: 'write' } }, { x: { method: 'POST', path: '/a', access: 'admin' } }, { x: { method: 'POST', path: '/a', headers: ['authorization'] } }, { x: { method: 'POST', path: '/a', headers: ['Host'] } }, { x: { method: 'POST', path: '/a', idempotencyHeader: 'cookie' } }, { x: { method: 'GET', path: '/a', url: 'https://evil.example' } }, { x: 'GET /a' },
  ];
  for (const operations of bad) assert.throws(() => readOperations(connector(operations)), invalid, JSON.stringify(operations));
  assert.throws(() => readOperations({ ...CONNECTOR, settings: {} }), invalid);
  // What a method does is assumed from the method: only a declaration can call a POST a read.
  const read = readOperations(connector(OPERATIONS));
  assert.deepEqual([read.get('get')?.access, read.get('search')?.access, read.get('update')?.access], ['read', 'read', 'write']);
});

test('the adapter describes its operations and reports health without telling what the system said', async () => {
  const sent: string[] = [];
  const outbound = createOutbound({ transport: async (request) => (sent.push(request.url), reply(503, { error: 'database password is hunter2' })), resolver: async () => [{ address: '93.184.216.34', family: 4 }] });
  let now = 1000;
  const adapter = createRestAdapter({ outbound, secrets: undefined, maxResponseBytes: 1000, clock: { now: () => (now += 5) } });
  const def = connector(OPERATIONS, { settings: { operations: OPERATIONS, healthPath: '/health' } });
  assert.deepEqual((await adapter.discover(tenantScope(SHOP), def)).map((operation) => [operation.name, operation.access, operation.description]), [['get', 'read', 'GET /orders/{orderId}/lines/{line}'], ['search', 'read', 'POST /search'], ['update', 'write', 'PUT /orders/{orderId}']]);
  const health = await adapter.health(tenantScope(SHOP), def);
  assert.deepEqual([health.ok, health.detail, sent], [false, 'status 503', ['https://orders.demo-shop.example/health']]);
  assert.equal((await adapter.health(tenantScope(SHOP), { ...def, location: 'https://10.0.0.1/api' })).detail, 'address_refused');
  assert.deepEqual([adapter.kind, adapter.supportsWrite], ['rest', true]);
});

test('whatever a system answers with an error, the caller gets a code and the governed wording only', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding(LOOKUP_BINDING);
  const leaks = 'stack trace at db.query(password=hunter2)';
  const outcomes: ActionOutcome[] = [];
  for (const status of [400, 401, 403, 404, 409, 422, 500, 502]) {
    made.system.instead = () => reply(status, { error: leaks }, { 'x-debug': leaks });
    outcomes.push(await made.request());
  }
  made.system.instead = () => {
    throw new Error(leaks);
  };
  outcomes.push(await made.request());
  assert.deepEqual(outcomes.map((outcome) => (outcome.status === 'failed' ? outcome.error.code : outcome.status)), ['validation_failed', 'credential_missing', 'credential_missing', 'not_found', 'conflict', 'validation_failed', 'unavailable', 'unavailable', 'unavailable']);
  assert.equal(JSON.stringify([outcomes, made.ledger.receipts, made.ledger.entries, made.storage.dump()]).includes('hunter2'), false);
  for (const outcome of outcomes) assert.deepEqual(Object.keys((outcome as Extract<ActionOutcome, { status: 'failed' }>).error).sort(), ['code', 'message', 'retryable'].filter((key) => key in (outcome as Extract<ActionOutcome, { status: 'failed' }>).error).sort());
});

test('an answer that is empty is a result of nothing, and a member named __proto__ is dropped', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, resultMapping: [] });
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [] });
  made.system.instead = () => ({ status: 204, headers: {}, body: new Uint8Array(0) });
  assert.equal((await made.request() as { result: unknown }).result, null);
  made.system.instead = () => ({ status: 200, headers: {}, body: new TextEncoder().encode('{"ok":true,"__proto__":{"polluted":true},"nested":{"__proto__":{"x":1},"y":2}}') });
  assert.deepEqual((await made.request() as { result: unknown }).result, { ok: true, nested: { y: 2 } });
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
});
