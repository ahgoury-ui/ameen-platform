/** Looking at a system before it is connected: no secret goes to an address one person typed, and nothing but a read is tried. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionDef, ConnectorDef, JsonObject, SecretRef } from '@ameen/kernel';
import type { Trial, TrialInput } from '../src/index.js';
import { CARD, CONNECTOR, EMAIL, LOOKUP, LOOKUP_BINDING, REFUND, REFUND_BINDING, SHOP, bench, everythingKept, reply, type Bench } from './fakes.js';
import { LOOKUP_BY_TOOL, TOOLS, ToolServer } from './tool-server.js';

const BY = { kind: 'staff', id: 'staff-maker' } as const;
const reason = (wanted: string) => (error: unknown): boolean => (error as { details?: { reason?: string } }).details?.reason === wanted;
const trial = (made: Bench, more: Partial<TrialInput> = {}): Promise<Trial> => made.as(SHOP, (scope) => made.gateway.explore.read(scope, { tenant: made.tenants.get(SHOP) as never, connector: CONNECTOR, action: LOOKUP, binding: LOOKUP_BINDING, args: { orderId: 'o-1' }, customerId: 'cust-7', by: BY, proposed: 'read', ...more }));

test('a read is tried only over a connection that a second person approved, exactly as it is', async () => {
  const made = bench();
  await assert.rejects(trial(made), reason('connection_not_approved'));
  await made.installConnector({ ...CONNECTOR, settings: { operations: {} } });
  for (const [what, connector] of [
    ['another address', { ...CONNECTOR, location: 'https://evil.example/api' }], ['another credential', { ...CONNECTOR, credentialRef: 'env:OTHER' as SecretRef }], ['the credential in another header', { ...CONNECTOR, settings: { ...CONNECTOR.settings, auth: { scheme: 'header', header: 'x-key' } } }],
    ['another connection', { ...CONNECTOR, id: 'other' }], ['no credential', (({ credentialRef: _none, ...rest }) => rest)(CONNECTOR)],
  ] as [string, ConnectorDef][]) await assert.rejects(trial(made, { connector, binding: { ...LOOKUP_BINDING, target: { ...LOOKUP_BINDING.target, ref: connector.id } } }), reason('connection_not_approved'), what);
  assert.equal(made.system.calls.length, 0);

  const { result, fields } = await trial(made);
  const text = JSON.stringify(result);
  assert.ok(text.includes('o-1') && !text.includes(CARD) && !text.includes(EMAIL), 'masked as for a customer');
  assert.deepEqual(fields.filter(({ pointer }) => pointer.startsWith('/customer') || pointer.startsWith('/lines')), [{ pointer: '/customer/id', type: 'text' }, { pointer: '/customer/email', type: 'text' }, { pointer: '/customer/card', type: 'text' }, { pointer: '/customer/nationalId', type: 'text' }, { pointer: '/lines/*/sku', type: 'text' }, { pointer: '/lines/*/note', type: 'text' }]);
  assert.equal(JSON.stringify(fields).includes(CARD), false, 'names, and no values');
  assert.equal(made.system.calls[0]?.path, '/api/orders/o-1?customer=cust-7');
  const [entry] = made.ledger.entries.filter(({ type }) => type === 'action.trial.read');
  assert.deepEqual([entry?.actor, entry?.subject], [BY, 'connector:orders']);
  assert.equal(everythingKept(made, []).includes('cust-7'), false, 'who was looked up is on record as a digest');
});

test('nothing that could change something is ever tried', async () => {
  const made = bench();
  await made.installConnector({ ...CONNECTOR, settings: { operations: {} } });
  await assert.rejects(trial(made, { action: REFUND, binding: REFUND_BINDING, args: { orderId: 'o-1', total: '1' } }), reason('trial_only_reads'));
  // Called a read by the one person who drafts it: a POST needs the second one first.
  const asRead: ActionDef = { ...LOOKUP, id: 'custom.search' };
  const connector = { ...CONNECTOR, settings: { operations: { search: { method: 'POST', path: '/search', access: 'read' } } } };
  const input = { action: asRead, connector, binding: { ...LOOKUP_BINDING, actionId: asRead.id, argumentMapping: [], target: { kind: 'connector', ref: 'orders', operation: 'search' } } } as const;
  await assert.rejects(trial(made, input), reason('trial_needs_an_approved_read'));
  assert.equal(made.system.calls.length, 0);
  // A GET whose name says that it changes something is one that nobody but the drafter calls a read.
  await made.installConnector({ ...CONNECTOR, settings: { operations: {} } });
  for (const proposed of ['unclear', undefined] as const) await assert.rejects(trial(made, { proposed } as Partial<TrialInput>), reason('trial_needs_an_approved_read'), String(proposed));
  assert.equal(made.system.calls.length, 0);
  await made.installConnector();
  assert.ok((await trial(made, { proposed: 'unclear' })).result, 'a second person has approved it as a look-up');
  made.system.calls.length = 0;
  await made.installConnector(connector);
  made.system.instead = () => reply(200, { found: 1 });
  assert.deepEqual((await trial(made, input)).result, { found: 1 });
});

test('nobody is looked up without being named, and nothing runs as a caller who is not there', async () => {
  const made = bench();
  await made.installConnector();
  const { customerId: _none, ...rest } = { tenant: made.tenants.get(SHOP) as never, connector: CONNECTOR, action: LOOKUP, binding: LOOKUP_BINDING, args: { orderId: 'o-1' }, customerId: '', by: BY };
  await assert.rejects(made.as(SHOP, (scope) => made.gateway.explore.read(scope, rest)), { code: 'unauthenticated' });
  await assert.rejects(trial(made, { binding: { ...LOOKUP_BINDING, settings: { runAs: 'caller' } } }), reason('trial_has_no_caller'));
  assert.equal(made.system.calls.length, 0);
});

test('a document is fetched without a credential, and never from the platform\'s own network', async () => {
  const made = bench({ hosts: { 'docs.demo-shop.example': [{ address: '93.184.216.40', family: 4 }], 'inside.demo-shop.example': [{ address: '192.168.1.9', family: 4 }], 'half.demo-shop.example': [{ address: '93.184.216.40', family: 4 }, { address: '127.0.0.1', family: 4 }] } });
  const get = (url: string): Promise<string> => made.as(SHOP, (scope) => made.gateway.explore.document(scope, url));
  made.system.instead = () => reply(200, { openapi: '3.0.0' });
  assert.equal(await get('https://docs.demo-shop.example/openapi.json'), '{"openapi":"3.0.0"}');
  assert.deepEqual(Object.keys(made.system.calls[0]?.headers ?? {}), ['accept']);
  for (const url of ['http://docs.demo-shop.example/a', 'https://inside.demo-shop.example/a', 'https://half.demo-shop.example/a', 'https://169.254.169.254/latest', 'https://localhost/a', 'https://[::1]/a', 'https://0x7f000001/', 'file:///etc/passwd', 'https://u:p@docs.demo-shop.example/', 'data:application/json,{}']) await assert.rejects(get(url), { code: 'forbidden' }, url);
  assert.equal(made.system.calls.length, 1);
  made.system.instead = () => reply(302, {}, { location: 'http://169.254.169.254/' });
  await assert.rejects(get('https://docs.demo-shop.example/moved'), reason('redirect_refused'));
  made.system.instead = () => reply(404, {});
  await assert.rejects(get('https://docs.demo-shop.example/gone'), reason('document_not_served'));
});

test('the tools of a server are listed with a credential only where the connection is approved, and a tool is tried only as approved', async () => {
  const server = new ToolServer();
  const made = bench({ transport: server.transport });
  const list = (connector: JsonObject | ConnectorDef) => made.as(SHOP, (scope) => made.gateway.explore.tools(scope, connector));
  await assert.rejects(list(TOOLS), reason('connection_not_approved'));
  assert.equal(server.seen.length, 0);
  const { credentialRef: _none, ...open } = TOOLS;
  assert.deepEqual((await list({ ...open, settings: {} })).operations.map(({ name, access }) => [name, access]), [['get_order', 'unclear'], ['refund_order', 'write']]);
  assert.equal(server.seen.some(({ headers }) => 'authorization' in headers), false);
  await assert.rejects(list(CONNECTOR), { code: 'validation_failed' });

  const listed = { ...TOOLS, settings: { tools: { refund_order: (TOOLS.settings['tools'] as JsonObject)['refund_order'] as JsonObject } } };
  await made.installConnector(listed);
  assert.equal((await list(TOOLS)).operations.length, 2);
  await assert.rejects(trial(made, { connector: TOOLS, binding: LOOKUP_BY_TOOL }), reason('trial_needs_an_approved_read'));
  await made.installConnector(TOOLS);
  assert.deepEqual((await trial(made, { connector: TOOLS, binding: LOOKUP_BY_TOOL })).result, { id: 'o-1', total: '12.00' });
});

test('a draft that could not be stored is told apart before anybody is asked, and is not stored', async () => {
  const made = bench();
  const { check } = made.gateway.explore;
  check(CONNECTOR, [LOOKUP_BINDING]);
  check(TOOLS, [LOOKUP_BY_TOOL]);
  for (const [connector, bindings] of [[{ ...CONNECTOR, credentialRef: 'the-password' }, []], [{ ...CONNECTOR, location: 'https://user:pass@shop.example' }, []], [{ ...CONNECTOR, settings: { operations: { x: { method: 'TRACE', path: '/', access: 'read' } } } }, []], [{ ...TOOLS, settings: { tools: { x: { access: 'read' } } } }, []], [CONNECTOR, [{ ...LOOKUP_BINDING, source: 'pack' }]]] as [unknown, unknown[]][]) assert.throws(() => check(connector, bindings), JSON.stringify([connector, bindings]));
  assert.deepEqual(await made.as(SHOP, (scope) => made.gateway.connectors.list(scope)), { items: [] });
});

test('one operation with a header that is refused by now is out of use, and the others of a connection in force are not', async () => {
  const made = bench();
  const operations = CONNECTOR.settings['operations'] as JsonObject;
  const old = { ...CONNECTOR, settings: { ...CONNECTOR.settings, operations: { ...operations, old: { method: 'POST', path: '/old', access: 'write', headers: ['x-forwarded-user'] } } } } as unknown as ConnectorDef;
  await made.installConnector(old);
  assert.deepEqual(made.gateway.explore.findings(old), [{ operation: 'old', code: 'operation_header_refused' }]);
  assert.ok(JSON.stringify((await trial(made, { connector: old })).result).includes('o-1'), 'the read beside it is answered');
  // It can be stored again with everything else as it is, but nothing new goes through what is refused.
  made.gateway.explore.check(old, [LOOKUP_BINDING]);
  assert.throws(() => made.gateway.explore.check(old, [{ ...LOOKUP_BINDING, target: { ...LOOKUP_BINDING.target, operation: 'old' } }]), reason('operation_header_refused'));
});
