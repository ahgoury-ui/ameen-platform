/** Reading an OpenAPI document that somebody else wrote: what is found, what is left out and why, and that a hostile one does nothing. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { MAX_DOCUMENT_CHARS, readOpenApi, type ImportedDocument } from '../src/import/openapi.js';
import type { ImportedOperation } from '../src/import/operations.js';

const reason = (wanted: string) => (error: unknown): boolean => (error as { details?: { reason?: string } }).details?.reason === wanted;
const doc = (paths: JsonObject, more: JsonObject = {}): string => JSON.stringify({ openapi: '3.0.3', info: { title: 'Orders', version: '1' }, paths, ...more });
const read = (paths: JsonObject, more?: JsonObject): ImportedDocument => readOpenApi(doc(paths, more));
const one = (item: JsonObject, path = '/orders', more?: JsonObject): ImportedOperation => {
  const { operations, skipped } = read({ [path]: item }, more);
  assert.ok(operations[0], JSON.stringify(skipped));
  return operations[0];
};
const json = (schema: JsonValue): JsonObject => ({ content: { 'application/json': { schema } } });

test('operations are found with what they take and give, as single values with a pointer each', () => {
  const { operations, skipped, title, servers, auth } = read({
    '/orders/{order-id}/': {
      parameters: [{ $ref: '#/components/parameters/Order' }, { name: 'verbose', in: 'query', schema: { type: 'boolean' } }],
      get: { operationId: 'getOrder', summary: 'Get an\u202e order\u0007', responses: { 200: json({ $ref: '#/components/schemas/Order' }) } },
      post: {
        operationId: 'cancel order', parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }, { name: 'X-Reason', in: 'header', schema: { type: 'string' } }, { name: 'verbose', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } }],
        requestBody: json({ type: 'object', required: ['why'], properties: { why: { enum: ['late', 'other'] }, note: { type: ['string', 'null'], description: 'Free text' }, when: { type: 'string', format: 'date' }, to: { type: 'object', properties: { 'a/b': { type: 'number' } } }, tags: { type: 'array', items: { type: 'string' } } } }),
        responses: { 201: json({ type: 'object', properties: { ok: { type: 'boolean' } } }) },
      },
    },
  }, {
    servers: [{ url: 'https://orders.demo-shop.example/v1/' }, { url: 'https://{region}.example' }, { url: '/relative' }, { url: 'https://u:p@x.example' }, { url: 'javascript:alert(1)' }],
    components: {
      securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } }, parameters: { Order: { name: 'order-id', in: 'path', required: true, schema: { type: 'string', pattern: '(a+)+$' } } },
      schemas: { Order: { allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', properties: { lines: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' }, qty: { type: 'integer' } } } } } }] }, Base: { type: 'object', properties: { id: { type: 'string' }, contact: { anyOf: [{ type: 'object', properties: { email: { type: 'string' } } }, { type: 'null' }] } } } },
    },
  });
  assert.deepEqual([title, servers, auth, skipped], ['Orders', ['https://orders.demo-shop.example/v1'], { scheme: 'header', header: 'x-api-key' }, []]);
  const [get, post] = operations;
  assert.deepEqual([get?.name, get?.access, get?.title, get?.rest], ['getOrder', 'read', 'Get an order', { method: 'GET', path: '/orders/{order_id}', headers: [] }]);
  assert.deepEqual(get?.inputs.map(({ pointer, type, required }) => [pointer, type, required]), [['/path/order_id', 'string', true], ['/query/verbose', 'boolean', false]]);
  assert.equal(JSON.stringify(get).includes('a+'), false, 'a pattern of the document is taken nowhere');
  assert.deepEqual(get?.outputs.map(({ pointer, name }) => [pointer, name]), [['/id', 'id'], ['/contact/email', 'email'], ['/lines/*/sku', 'sku'], ['/lines/*/qty', 'qty']]);
  assert.deepEqual([post?.name, post?.access, post?.idempotency, post?.rest?.headers], ['cancel_order', 'write', 'idempotency-key', ['x-reason']]);
  assert.deepEqual(post?.inputs.map(({ pointer, type, required }) => [pointer, type, required]), [['/path/order_id', 'string', true], ['/query/verbose', 'integer', true], ['/headers/x-reason', 'string', false], ['/body/why', 'enum', true], ['/body/note', 'string', false], ['/body/when', 'date', false], ['/body/to/a~1b', 'number', false]]);
  assert.deepEqual(post?.leftOut, [{ pointer: '/body/tags', reason: 'list', required: false }]);
});

test('what an operation does is not told by its method alone', () => {
  const ok = { responses: {} };
  const access = (path: string, item: JsonObject): unknown => (({ access: found, notes }) => [found, notes])(one(item, path));
  assert.deepEqual(access('/orders', { get: ok }), ['read', []]);
  assert.deepEqual(access('/orders/{id}/cancel', { get: ok }), ['unclear', ['get_may_change']]);
  assert.deepEqual(access('/x', { get: { ...ok, operationId: 'deleteOrder' } }), ['unclear', ['get_may_change']]);
  assert.deepEqual(access('/x', { get: { ...ok, summary: 'Cancels an order' } }), ['unclear', ['get_may_change']]);
  assert.deepEqual(access('/orders/search', { post: { ...ok, operationId: 'searchOrders', deprecated: true } }), ['write', ['post_may_read', 'deprecated']]);
  for (const method of ['post', 'put', 'patch', 'delete']) assert.deepEqual(access('/orders', { [method]: ok }), ['write', []]);
});

test('an operation that cannot be called safely as it is described is left out, with the reason', () => {
  const get = (more: JsonObject): JsonObject => ({ get: { responses: {}, ...more } });
  const post = (requestBody: JsonValue): JsonObject => ({ post: { responses: {}, requestBody } });
  const cases: readonly (readonly [string, string, JsonObject])[] = [
    ['own_server', '/a', get({ servers: [{ url: 'https://evil.example' }] })], ['own_server', '/a', { servers: [], ...get({}) }],
    ['path_unusable', '/a/../b', get({})], ['path_unusable', '/a?x=1', get({})], ['path_unusable', '//evil.example', get({})], ['path_unusable', '/a%2f..', get({})], ['path_unusable', 'https://evil.example/a', get({})],
    ['header_not_allowed', '/a', get({ parameters: [{ name: 'Host', in: 'header', required: true, schema: { type: 'string' } }] })], ['header_not_allowed', '/a', get({ parameters: [{ name: 'x\r\ny', in: 'header', required: true, schema: { type: 'string' } }] })],
    ['cookie_not_allowed', '/a', get({ parameters: [{ name: 's', in: 'cookie', required: true, schema: { type: 'string' } }] })],
    ['parameter_unusable', '/a', get({ parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'array', items: { type: 'string' } } }] })], ['parameter_unusable', '/a', get({ parameters: [{ $ref: 'https://evil.example/p.json' }] })], ['parameter_unusable', '/a', get({ parameters: [{ $ref: '#/components/nowhere' }] })],
    ['body_not_json', '/a', post({ required: true, content: { 'multipart/form-data': {} } })], ['body_unusable', '/a', post({ required: true, ...json({ type: 'object', required: ['items'], properties: { items: { type: 'array', items: {} } } }) })], ['body_unusable', '/a', post(json({ type: 'string' }))],
    ['external_reference', '/a', post({ $ref: 'file:///etc/passwd' })], ['external_reference', '/a', { $ref: 'https://evil.example/paths.json' }],
    ['too_many_inputs', '/a', get({ parameters: Array.from({ length: 41 }, (_unused, index) => ({ name: `p${index}`, in: 'query', schema: { type: 'string' } })) })],
  ];
  for (const [why, path, item] of cases) {
    const { operations, skipped } = read({ [path]: item, '/fine': get({}) });
    assert.deepEqual([operations.map(({ rest }) => rest?.path), skipped.map((found) => found.reason)], [['/fine'], [why]], `${why} ${path}`);
  }
});

test('names of its own for every operation, and none that looks like another', () => {
  const { operations } = read({ '/a': { get: { operationId: 'getOrder', responses: {} } }, '/b': { get: { operationId: 'GetOrder', responses: {} } }, '/c': { get: { operationId: 'g\u0435tOrder', responses: {} } }, '/d': { get: { operationId: '__proto__', responses: {} } }, '/{a-b}/{a.b}': { get: { responses: {} } } });
  assert.deepEqual(operations.map(({ name }) => name), ['getOrder', 'GetOrder_2', 'get_c', 'get_d', 'get_a_b_a_b_2']);
  assert.deepEqual(operations[4]?.inputs.map(({ pointer }) => pointer), ['/path/a_b', '/path/a_b_2']);
});

test('names that reach into the language, circles and choices are left out of the fields', () => {
  const node = { type: 'object', properties: { id: { type: 'string' }, parent: { $ref: '#/components/schemas/Node' } } };
  const schema = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"},"a\\u200bb":{"type":"string"},"node":{"$ref":"#/components/schemas/Node"},"self":{"$ref":"#/components/schemas/Self"},"pick":{"oneOf":[{"type":"string"},{"type":"integer"}]},"any":{},"map":{"type":"object","additionalProperties":true}}}') as JsonObject;
  const found = one({ get: { responses: { 200: json(schema) } } }, '/x', { components: { schemas: { Node: node, Self: { $ref: '#/components/schemas/Self' } } } });
  assert.deepEqual(found.outputs.map(({ pointer }) => pointer), ['/node/id', '/node/parent/id', '/node/parent/parent/id', '/node/parent/parent/parent/id', '/node/parent/parent/parent/parent/id']);
  assert.deepEqual(new Set(found.leftOut.map(({ reason: why }) => why)), new Set(['name_unusable', 'too_deep', 'reference_unusable', 'choice', 'unknown_type', 'free_object']));
});

test('what would be taken for another method, address or sender is not imported, and keeps an operation out that needs it', () => {
  const parameter = (name: string, where: string, required: boolean): JsonObject => ({ name, in: where, required, schema: { type: 'string' } });
  const headers = ['X-HTTP-Method-Override', 'X-HTTP-Method', 'X-Method-Override', 'X-Original-URL', 'X-Rewrite-URL', 'X-Forwarded-Proto', 'Forwarded', 'X-Real-IP'];
  const body = (required: string[]): JsonObject => json({ type: 'object', required, properties: { _method: { type: 'string' }, method: { type: 'string' }, deep: { type: 'object', properties: { _method: { type: 'string' } } } } });
  const found = one({ post: { parameters: [...headers.map((name) => parameter(name, 'header', false)), parameter('_method', 'query', false), parameter('method', 'query', false)], requestBody: body([]), responses: {} } });
  assert.deepEqual([found.inputs.map(({ pointer }) => pointer), found.rest?.headers], [['/query/method', '/body/method', '/body/deep/_method'], []]);
  assert.deepEqual(found.leftOut.map(({ pointer }) => pointer), ['/query/_method', '/body/_method']);
  const left = (item: JsonObject): unknown => read({ '/x': { post: { responses: {}, ...item } } }).skipped[0]?.reason;
  for (const name of headers) assert.equal(left({ parameters: [parameter(name, 'header', true)] }), 'header_not_allowed', name);
  assert.equal(left({ parameters: [parameter('_method', 'query', true)] }), 'parameter_unusable');
  assert.equal(left({ requestBody: body(['_method']) }), 'body_unusable');
});

test('a document that is not one, or that would take long, is refused at once', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['document_not_json', 'openapi: 3.0.0\npaths: {}'], ['document_not_json', '[]'], ['document_not_json', '{"openapi":'], ['document_not_json', `${'{"a":'.repeat(200_000)}1${'}'.repeat(200_000)}`], ['document_too_large', ' '.repeat(MAX_DOCUMENT_CHARS + 1)],
    ['document_not_openapi_3', '{"swagger":"2.0","paths":{}}'], ['document_not_openapi_3', '{"openapi":3,"paths":{}}'], ['document_without_paths', '{"openapi":"3.1.0"}'],
    ['document_has_too_many_operations', doc(Object.fromEntries(Array.from({ length: 301 }, (_unused, index) => [`/p${index}`, { get: {} }])))],
  ];
  for (const [why, text] of cases) assert.throws(() => readOpenApi(text), reason(why), why);

  // A small document that stands for a very large one: ten references to ten references, and so on.
  const bomb = Object.fromEntries(Array.from({ length: 12 }, (_unused, level) => [`L${level}`, { type: 'object', properties: Object.fromEntries(Array.from({ length: 10 }, (_none, index) => [`p${index}`, level === 11 ? { type: 'string' } : { $ref: `#/components/schemas/L${level + 1}` }])) }]));
  const started = process.threadCpuUsage();
  const answer = { get: { responses: { 200: json({ $ref: '#/components/schemas/L0' }) } } };
  // Once, it is looked at until there is more than a person would read. Again and again, that adds up.
  const [once] = read({ '/x': answer }, { components: { schemas: bomb } }).operations;
  assert.deepEqual([once?.outputs, once?.leftOut.length], [[], 200]);
  const large = { type: 'object', properties: Object.fromEntries(Array.from({ length: 900 }, (_none, index) => [`q${index}`, { type: 'string' }])) };
  const merged = Object.fromEntries(Array.from({ length: 5 }, (_none, index) => [`M${index}`, { allOf: Array.from({ length: 90 }, () => ({ $ref: '#/components/schemas/Large' })) }]));
  const often = Object.fromEntries(Array.from({ length: 5 }, (_none, index) => [`/x${index}`, { get: { responses: { 200: json({ $ref: `#/components/schemas/M${index}` }) } } }]));
  assert.throws(() => read(often, { components: { schemas: { Large: large, ...merged } } }), reason('document_too_complex'));
  const { user, system } = process.threadCpuUsage(started);
  assert.ok(user + system < 2_000_000);
});
