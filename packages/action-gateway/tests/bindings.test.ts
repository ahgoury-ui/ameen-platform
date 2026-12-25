/**
 * Which binding an action runs on, what puts a binding or a connector into force, and what a write
 * needs: an approved binding, a connector that is not read-only, and confirmation where the risk
 * is high (held in acceptance.test.ts).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionBinding, type ActionOutcome, type ConnectorAdapter, type JsonObject, type JsonValue, type SecretRef, type TenantId } from '@ameen/kernel';
import { ADMIN, CONNECTOR, HOTEL, LOOKUP, LOOKUP_BINDING, REFUND, REFUND_BINDING, SHOP, START, bench, connected, iso, tenant, tokenOf, type Bench } from './fakes.js';

const code = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);
const stageOf = (made: Bench, outcome: ActionOutcome): string => {
  const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
  return `${String(receipt['stage'])}/${String(receipt['outcome'])}/${String(receipt['errorCode'])}`;
};
const sourceOf = (made: Bench, outcome: ActionOutcome): unknown => ((made.ledger.receipt(outcome.receiptId) as unknown as JsonObject)['execution'] as JsonObject | undefined)?.['bindingSource'];
const HOOK_BINDING: ActionBinding = { actionId: LOOKUP.id, version: 'pack-1', source: 'pack', target: { kind: 'pack', ref: 'orders.lookup-hook' }, argumentMapping: [], resultMapping: [], approval: { state: 'approved' }, secrets: {} };
const mediumRefund = { ...REFUND, riskTier: 'medium' } as const;
const refund = { actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' } } as const;

test('the tenant binding comes first, then the default of the pack, then demonstration data for a demo tenant only', async () => {
  const hooks = { 'orders.lookup-hook': async () => ({ from: 'hook' }) };
  const fixtures = { get: async () => ({ from: 'fixture' }) };
  const made = bench({ gateway: { hooks, fixtures } });
  made.tenants.set(SHOP, tenant(SHOP, 'demo'));

  const third = await made.request();
  assert.deepEqual([(third as { result: JsonValue }).result, sourceOf(made, third)], [{ from: 'fixture' }, 'fixture']);

  made.packs.defaults.set(LOOKUP.id, HOOK_BINDING);
  const second = await made.request();
  assert.deepEqual([(second as { result: JsonValue }).result, sourceOf(made, second)], [{ from: 'hook' }, 'pack']);

  await made.installConnector();
  await made.installBinding(LOOKUP_BINDING);
  const first = await made.request();
  assert.equal(sourceOf(made, first), 'tenant');
  assert.equal(made.system.gets(), 1);
});

test('a tenant binding that was revoked refuses: nothing else answers in its place', async () => {
  const fixtures = { get: async () => ({ from: 'fixture' }) };
  const made = await connected({ gateway: { hooks: { 'orders.lookup-hook': async () => ({ from: 'hook' }) }, fixtures } });
  made.tenants.set(SHOP, tenant(SHOP, 'demo'));
  made.packs.defaults.set(LOOKUP.id, HOOK_BINDING);
  assert.equal((await made.request()).status, 'executed');

  assert.equal(await made.gateway.bindings.revoke(tenantScope(SHOP), LOOKUP.id, ADMIN), true);
  const outcome = await made.request();
  assert.equal(stageOf(made, outcome), 'binding/refused/binding_missing');
  assert.equal(made.system.gets(), 1, 'the system is not called again');
  assert.deepEqual(made.ledger.entries.map((entry) => entry.type).filter((type) => type.startsWith('action.binding')).slice(-1), ['action.binding.revoked']);
  assert.equal(await made.gateway.bindings.revoke(tenantScope(SHOP), LOOKUP.id, ADMIN), false, 'nothing is in force to revoke');
});

test('a proposal changes nothing until a second person has approved it', async () => {
  const made = bench();
  const scope = tenantScope(SHOP);
  await made.gateway.connectors.propose(scope, CONNECTOR, ADMIN);
  const proposal = await made.gateway.bindings.propose(scope, LOOKUP_BINDING, ADMIN);

  assert.equal(code(await made.request()), 'binding_missing');
  assert.equal(await made.gateway.bindings.active(scope, LOOKUP.id), undefined);
  assert.deepEqual(proposal.payload, { id: LOOKUP.id, digest: proposal.digest, replaces: null });
  assert.match(proposal.digest, /^sha-256:/);
  assert.deepEqual(made.ledger.entries.map((entry) => entry.type), ['action.connector.proposed', 'action.binding.proposed']);

  // The change kinds are what the approvals of the policy module are given: two people, no break-glass.
  const [bindingKind, connectorKind] = made.gateway.changeKinds;
  assert.deepEqual([bindingKind?.kind, bindingKind?.proposePermission, bindingKind?.approvePermission, bindingKind?.breakGlass], ['action.binding.activate', 'config.propose', 'config.approve', false]);
  assert.deepEqual([connectorKind?.kind, connectorKind?.breakGlass], ['action.connector.activate', false]);
  assert.equal(bindingKind?.subjectOf(proposal.payload), `binding:${LOOKUP.id}@${proposal.digest}`, 'the approval names the exact content');
});

test('proposing and revoking need the permission to; without it nothing is stored', async () => {
  const made = bench();
  const scope = tenantScope(SHOP);
  const agent = { ...ADMIN, id: 'staff-agent', roles: ['agent'] };
  await assert.rejects(made.gateway.bindings.propose(scope, LOOKUP_BINDING, agent), { code: 'forbidden' });
  await assert.rejects(made.gateway.connectors.propose(scope, CONNECTOR, agent), { code: 'forbidden' });
  await made.installConnector();
  await made.installBinding(LOOKUP_BINDING);
  await assert.rejects(made.gateway.bindings.revoke(scope, LOOKUP.id, agent), { code: 'forbidden' });
  assert.equal((await made.request()).status, 'executed');
  assert.equal(made.ledger.entries.some((entry) => entry.actor.id === 'staff-agent'), false);
});

test('an approval puts exactly the approved content into force, over exactly the state it was given for', async () => {
  const made = bench();
  const scope = tenantScope(SHOP);
  const [bindingKind] = made.gateway.changeKinds;
  const apply = (payload: JsonObject, id: string): Promise<void> => bindingKind?.apply(scope, { id, subject: 'x', payload, appliedBy: { kind: 'staff', id: 'staff-checker' } }) ?? Promise.reject(new Error('no kind'));
  await made.installConnector();

  // A proposal that was edited in storage after it was approved is not what was approved.
  const edited = await made.gateway.bindings.propose(scope, LOOKUP_BINDING, ADMIN);
  assert.equal(made.storage.tamperDocument(SHOP, 'actions.bindings.drafts', (value) => ({ ...value, value: { ...(value['value'] as JsonObject), target: { kind: 'connector', ref: 'orders', operation: 'refundOrder' } } })), 1);
  await assert.rejects(apply(edited.payload, 'chg-a'), { code: 'integrity_failed' });
  assert.equal(await made.gateway.bindings.active(scope, LOOKUP.id), undefined);

  // An approval for content nobody proposed, and a payload that is not one.
  await assert.rejects(apply({ id: LOOKUP.id, digest: 'sha-256:AAAA', replaces: null }, 'chg-b'), { code: 'not_found' });
  await assert.rejects(apply({ id: LOOKUP.id, digest: edited.digest, replaces: null, extra: 1 }, 'chg-c'), { code: 'validation_failed' });

  // Two proposals approved against the same state: the first applies, the second finds the state changed.
  const one = await made.gateway.bindings.propose(scope, { ...LOOKUP_BINDING, version: '2' }, ADMIN);
  const two = await made.gateway.bindings.propose(scope, { ...LOOKUP_BINDING, version: '3' }, ADMIN);
  await apply(one.payload, 'chg-d');
  await assert.rejects(apply(two.payload, 'chg-e'), { code: 'conflict' });
  const active = await made.gateway.bindings.active(scope, LOOKUP.id);
  assert.deepEqual([active?.value.version, active?.state, active?.changeId, active?.digest], ['2', 'approved', 'chg-d', one.digest]);
  // The same approval applied a second time does not apply again either.
  await assert.rejects(apply(one.payload, 'chg-f'), { code: 'conflict' });
});

test('a binding or connector in force that was edited in storage refuses instead of running', async () => {
  const made = await connected();
  assert.equal(made.storage.tamperDocument(SHOP, 'actions.bindings', (value) => ({ ...value, value: { ...(value['value'] as JsonObject), argumentMapping: [] } })), 2);
  assert.equal(stageOf(made, await made.request()), 'binding/refused/integrity_failed');

  const other = await connected();
  assert.equal(other.storage.tamperDocument(SHOP, 'actions.connectors', (value) => ({ ...value, value: { ...(value['value'] as JsonObject), location: 'https://elsewhere.example/api' } })), 1);
  assert.equal(stageOf(other, await other.request()), 'binding/refused/integrity_failed');
  assert.equal(made.system.calls.length + other.system.calls.length, 0);
});

test('what is not a binding or a connector is not accepted as a proposal', async () => {
  const made = bench();
  const scope = tenantScope(SHOP);
  const badBindings: readonly unknown[] = [
    { ...LOOKUP_BINDING, source: 'pack' },
    { ...LOOKUP_BINDING, source: 'fixture' },
    { ...LOOKUP_BINDING, target: { kind: 'connector', ref: 'https://user:pw@host/' } },
    { ...LOOKUP_BINDING, target: { kind: 'shell', ref: 'x' } },
    { ...LOOKUP_BINDING, secrets: { token: 'a-real-secret-value' } },
    { ...LOOKUP_BINDING, argumentMapping: [{ to: '/path/orderId', template: '{{orderId}}' }] },
    { ...LOOKUP_BINDING, argumentMapping: [{ to: '/__proto__/x', from: '/orderId' }] },
    { ...LOOKUP_BINDING, settings: { runAs: 'admin' } },
    { ...LOOKUP_BINDING, unknown: true },
    'binding',
  ];
  for (const value of badBindings) await assert.rejects(made.gateway.bindings.propose(scope, value as never, ADMIN), { code: 'validation_failed' }, JSON.stringify(value));
  const badConnectors: readonly unknown[] = [
    { ...CONNECTOR, location: 'https://user:password@orders.demo-shop.example/api' },
    { ...CONNECTOR, location: 'https://orders.demo-shop.example/api?token=abc' },
    { ...CONNECTOR, credentialRef: 'orders-system-credential-1' },
    { ...CONNECTOR, credentialRef: 'ssm:orders' },
    { ...CONNECTOR, id: 'Orders System' },
    { ...CONNECTOR, readOnly: 'no' },
    { ...CONNECTOR, allow: ['http://127.0.0.1:8080'] },
  ];
  for (const value of badConnectors) await assert.rejects(made.gateway.connectors.propose(scope, value as never, ADMIN), { code: 'validation_failed' }, JSON.stringify(value));
  assert.deepEqual(made.ledger.entries, []);
  // An error about a secret never repeats what was passed.
  const error = await made.gateway.connectors.propose(scope, { ...CONNECTOR, credentialRef: 'orders-system-credential-1' as SecretRef }, ADMIN).catch((caught: unknown) => caught);
  assert.equal(JSON.stringify([error, String(error)]).includes('orders-system-credential-1'), false);
});

test('the approval a binding claims for itself counts for nothing', async () => {
  const made = bench();
  await made.installConnector();
  await made.gateway.bindings.propose(tenantScope(SHOP), { ...LOOKUP_BINDING, approval: { state: 'approved', by: { kind: 'staff', id: 'me' } } } as never, ADMIN);
  assert.equal(code(await made.request()), 'binding_missing');
});

test('a write needs a connector that is not read-only, whatever the binding says', async () => {
  const made = bench();
  made.packs.actions.set(REFUND.id, mediumRefund);
  await made.installConnector({ ...CONNECTOR, readOnly: true });
  await made.installBinding(LOOKUP_BINDING);
  await made.installBinding(REFUND_BINDING);

  const write = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '10.00' } });
  assert.equal(stageOf(made, write), 'binding/refused/forbidden');
  assert.equal(made.system.calls.length, 0);
  assert.equal(made.ledger.entries.some((entry) => entry.type === 'action.execution.started'), false);
  assert.equal((await made.request()).status, 'executed', 'reads still work');
});

test('a read cannot be the way to an operation that writes', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, target: { kind: 'connector', ref: 'orders', operation: 'refundOrder' } });
  const outcome = await made.request();
  assert.equal(stageOf(made, outcome), 'binding/refused/forbidden');
  assert.equal(made.system.calls.length, 0);
});

test('a write through the default binding of a pack needs that binding to be approved', async () => {
  let ran = 0;
  const made = bench({ gateway: { hooks: { 'orders.refund-hook': async () => ({ done: (ran += 1) }) } } });
  made.packs.actions.set(REFUND.id, mediumRefund);
  const binding: ActionBinding = { ...HOOK_BINDING, actionId: REFUND.id, target: { kind: 'pack', ref: 'orders.refund-hook' }, approval: { state: 'pending' } };
  made.packs.defaults.set(REFUND.id, binding);
  const args = { orderId: 'o-1', total: '10.00' };

  assert.equal(stageOf(made, await made.request({ actionId: REFUND.id, args })), 'binding/refused/binding_missing');
  made.packs.defaults.set(REFUND.id, { ...binding, approval: { state: 'rejected' } });
  assert.equal(code(await made.request({ actionId: REFUND.id, args })), 'binding_missing');
  assert.equal(ran, 0);

  made.packs.defaults.set(REFUND.id, { ...binding, approval: { state: 'approved' } });
  assert.equal((await made.request({ actionId: REFUND.id, args })).status, 'executed');
  assert.equal(ran, 1);
  // A pack cannot pass its binding off as the tenant's own, nor bind another action.
  made.packs.defaults.set(REFUND.id, { ...binding, source: 'tenant', approval: { state: 'approved' } });
  assert.equal(code(await made.request({ actionId: REFUND.id, args })), 'binding_missing');
  made.packs.defaults.set(REFUND.id, { ...binding, actionId: LOOKUP.id, approval: { state: 'approved' } });
  assert.equal(code(await made.request({ actionId: REFUND.id, args })), 'binding_missing');
  assert.equal(ran, 1);
});

test('a connector that is missing, disabled, of an unknown kind or outside the region of the tenant refuses at the binding stage', async () => {
  const cases: readonly (readonly [string, (made: Bench) => Promise<void>, string])[] = [
    ['missing', async () => undefined, 'binding_missing'],
    ['disabled', (made) => made.installConnector({ ...CONNECTOR, enabled: false }), 'binding_missing'],
    ['unknown kind', (made) => made.installConnector({ ...CONNECTOR, kind: 'soap' }), 'binding_missing'],
    ['no driver for this kind', (made) => made.installConnector({ ...CONNECTOR, kind: 'sqlserver' }), 'binding_missing'],
    ['no parser for this kind', (made) => made.installConnector({ ...CONNECTOR, kind: 'excel' }), 'binding_missing'],
    ['revoked', async (made) => void (await made.installConnector(), await made.gateway.connectors.revoke(tenantScope(SHOP), 'orders', ADMIN)), 'binding_missing'],
    ['operation not declared', (made) => made.installConnector({ ...CONNECTOR, settings: { operations: {} } }), 'binding_missing'],
    ['outside the region', async (made) => void (made.tenants.set(SHOP, tenant(SHOP, 'live', { residency: { restrict: true, home: 'ae-1', allowed: ['ae-2'] } })), await made.installConnector({ ...CONNECTOR, region: 'eu-1' })), 'residency_violation'],
    ['credential cannot be resolved', async (made) => void (made.secrets.values.clear(), await made.installConnector()), 'credential_missing'],
  ];
  for (const [what, prepare, expected] of cases) {
    const made = bench();
    await made.installBinding(LOOKUP_BINDING);
    await prepare(made);
    const outcome = await made.request();
    assert.equal(stageOf(made, outcome), `binding/refused/${expected}`, what);
    assert.equal(made.system.calls.length, 0, what);
  }
});

test('bindings and connectors of one tenant do not exist for another', async () => {
  const made = await connected();
  assert.equal(code(await made.request({}, HOTEL)), 'binding_missing');
  assert.equal(await made.gateway.bindings.active(tenantScope(HOTEL), LOOKUP.id), undefined);
  assert.equal(await made.gateway.connectors.active(tenantScope(HOTEL), 'orders'), undefined);
  // A binding of the other tenant to a connector with the same name finds no such connector.
  await made.installBinding(LOOKUP_BINDING, HOTEL);
  assert.equal(code(await made.request({}, HOTEL)), 'binding_missing');
  // An approval of one tenant cannot be applied in another.
  const proposal = await made.gateway.connectors.propose(tenantScope(SHOP), { ...CONNECTOR, displayName: 'Orders 2' }, ADMIN);
  const [, connectorKind] = made.gateway.changeKinds;
  await assert.rejects(connectorKind?.apply(tenantScope(HOTEL), { id: 'chg-x', subject: 'x', payload: proposal.payload, appliedBy: { kind: 'staff', id: 'c' } }) ?? Promise.resolve(), { code: 'not_found' });
  assert.equal(made.system.calls.length, 0);
  assert.equal(made.ledger.entries.filter((entry) => entry.tenantId === HOTEL).every((entry) => entry.type.startsWith('action.binding')), true);
});

test('an executor of a further kind is used for bindings of that kind, and a pack hook that is not registered refuses', async () => {
  const seen: unknown[] = [];
  const made = bench({ gateway: { executors: [{ kind: 'mcp', execute: async (_scope, request) => (seen.push(request.args), { data: { via: 'tools' }, target: 'tool-server/lookup', startedAt: iso(START), finishedAt: iso(START) }) }] } });
  made.packs.defaults.set(LOOKUP.id, { ...HOOK_BINDING, target: { kind: 'mcp', ref: 'tool-server', operation: 'lookup' }, argumentMapping: [{ to: '/id', from: '/orderId' }] });
  const outcome = await made.request();
  assert.deepEqual((outcome as { result: JsonValue }).result, { via: 'tools' });
  assert.deepEqual(seen, [{ id: 'o-1' }], 'the executor is given the mapped arguments');

  made.packs.defaults.set(LOOKUP.id, HOOK_BINDING);
  assert.equal(code(await made.request()), 'binding_missing');
  assert.equal((ADMIN.tenantId as TenantId) === SHOP, true);
});

test('calling a binding demonstration data exempts nothing that reaches a system: only a fixture target needs no approval', async () => {
  const labelled = { ...REFUND_BINDING, source: 'fixture' } as const;
  const made = bench();
  made.tenants.set(SHOP, tenant(SHOP, 'demo'));
  await made.installConnector();
  // A demo tenant, a real connector, and a default of the pack that nobody approved.
  made.packs.defaults.set(REFUND.id, { ...labelled, approval: { state: 'pending' } });
  const refused = await made.confirm(tokenOf(await made.request(refund)));
  assert.equal(stageOf(made, refused), 'binding/refused/binding_missing');
  assert.equal(made.system.posts(), 0, 'nothing was sent to the system');

  // Approved, the same binding runs for the demo tenant, and still for no live one.
  made.packs.defaults.set(REFUND.id, { ...labelled, approval: { state: 'approved' } });
  assert.equal((await made.confirm(tokenOf(await made.request(refund)))).status, 'executed');
  made.tenants.set(SHOP, tenant(SHOP, 'live'));
  assert.equal(stageOf(made, await made.confirm(tokenOf(await made.request(refund)))), 'binding/refused/binding_missing');
  assert.equal(made.system.posts(), 1);
});

test('the region a binding names for its target is held to the regions of the tenant, whatever carries the call out', async () => {
  const ran: string[] = [];
  const made = bench({ gateway: { hooks: { own: async () => (ran.push('hook'), {}) } } });
  made.tenants.set(SHOP, tenant(SHOP, 'live', { residency: { restrict: true, home: 'ae-1', allowed: ['ae-2'] } } as never));
  await made.installBinding({ ...LOOKUP_BINDING, target: { kind: 'pack', ref: 'own', region: 'eu-1' } } as never);
  assert.equal(stageOf(made, await made.request()), 'binding/refused/residency_violation');
  assert.deepEqual(ran, []);
  await made.installBinding({ ...LOOKUP_BINDING, version: '2', target: { kind: 'pack', ref: 'own', region: 'ae-2' } } as never);
  const done = await made.request();
  assert.equal(done.status, 'executed');
  assert.equal(((made.ledger.receipt(done.receiptId) as unknown as JsonObject)['execution'] as JsonObject)['region'], 'ae-2', 'the receipt says where it ran');
});

test('an adapter with only the kernel\'s contract is asked what an operation is before it is called', async () => {
  const called: string[] = [];
  const adapter: ConnectorAdapter = {
    kind: 'legacy', supportsWrite: true,
    invoke: async (_scope, _connector, call) => (called.push(call.operation), { data: { done: true }, truncated: false }),
    discover: async () => [{ name: 'getOrder', access: 'read', inputs: [], outputs: [] }, { name: 'refundOrder', access: 'write', inputs: [], outputs: [] }],
    health: async () => ({ ok: true, latencyMs: 0, checkedAt: iso(START) }),
  };
  const made = bench({ gateway: { connectors: { adapters: [adapter] } } });
  await made.installConnector({ ...CONNECTOR, kind: 'legacy' });
  await made.installBinding({ ...LOOKUP_BINDING, target: { kind: 'connector', ref: 'orders', operation: 'refundOrder' } });
  assert.equal(stageOf(made, await made.request()), 'binding/refused/forbidden', 'a read is not the way to an operation that writes');
  await made.installBinding({ ...LOOKUP_BINDING, version: '2', target: { kind: 'connector', ref: 'orders', operation: 'deleteAll' } });
  assert.equal(stageOf(made, await made.request()), 'binding/refused/binding_missing', 'an operation the adapter does not declare is not called');
  assert.deepEqual(called, []);
  await made.installBinding({ ...LOOKUP_BINDING, version: '3' });
  assert.equal((await made.request()).status, 'executed');
  assert.deepEqual(called, ['getOrder']);
});

test('an approved change can take the tenant\'s own binding away, and what the pack ships holds again', async () => {
  const made = bench();
  const scope = tenantScope(SHOP);
  const [kind] = made.gateway.changeKinds;
  const apply = (payload: JsonObject): Promise<void> => kind!.apply(scope, { id: 'chg-1', subject: 'x', payload, appliedBy: { kind: 'staff', id: 'staff-checker' } });
  await made.installConnector();
  await assert.rejects(apply({ id: LOOKUP.id, digest: null, replaces: null }), { code: 'validation_failed' });
  await made.installBinding(LOOKUP_BINDING);
  const { digest } = (await made.gateway.bindings.active(scope, LOOKUP.id))!;
  await made.gateway.bindings.revoke(scope, LOOKUP.id, ADMIN);
  await assert.rejects(apply({ id: LOOKUP.id, digest: null, replaces: { digest, state: 'approved' } }), { code: 'conflict' });
  await apply({ id: LOOKUP.id, digest: null, replaces: { digest, state: 'revoked' } });
  assert.equal(await made.gateway.bindings.active(scope, LOOKUP.id), undefined);
  assert.equal(made.ledger.entries.at(-1)?.type, 'action.binding.removed');
});
