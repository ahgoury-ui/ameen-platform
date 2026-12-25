/**
 * A binding whose system needs the call to run as the caller. Handed forward by work package 01:
 * when no caller is present, the caller has no token, or the caller is neither the customer nor an
 * agent holding the customer's mandate, the gateway refuses at the binding stage with
 * `credential_missing`. It never falls back to the connector's own credential.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SecretValue, type ActionBinding, type ActionExecutor, type ActionOutcome, type ConnectorAdapter, type ConnectorDef, type JsonObject, type Principal, type SecretRef, type TenantId } from '@ameen/kernel';
import { createOutbound } from '../src/index.js';
import { CONNECTOR, HOTEL, LOOKUP_BINDING, REFUND, REFUND_BINDING, SHOP, START, bench, everythingKept, iso, tokenOf, type Bench } from './fakes.js';

const { credentialRef: _own, ...WITHOUT_OWN } = CONNECTOR;
/** Runs as the caller and has no credential of its own. */
const AS_CALLER: ConnectorDef = { ...WITHOUT_OWN, settings: { ...CONNECTOR.settings, runAs: 'caller', audience: 'https://orders.demo-shop.example' } };
/** Runs as the caller and also identifies itself, in a header of its own. */
const WITH_OWN: ConnectorDef = { ...AS_CALLER, credentialRef: 'env:ORDERS_TOKEN' as SecretRef, settings: { ...AS_CALLER.settings, auth: { scheme: 'header', header: 'x-api-key' } } };
const customer = (more: Partial<Principal> = {}): Principal => ({ kind: 'customer', id: 'cust-7', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: iso(START), subjectToken: new SecretValue('customer-own-token-1'), ...more });
const stageOf = (made: Bench, outcome: ActionOutcome): string => {
  const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
  return `${String(receipt['stage'])}/${String(receipt['outcome'])}/${String(receipt['errorCode'])}`;
};

async function asCaller(connector: ConnectorDef = AS_CALLER): Promise<Bench> {
  const made = bench();
  await made.installConnector(connector);
  await made.installBinding(LOOKUP_BINDING);
  await made.installBinding(REFUND_BINDING);
  return made;
}

test('the call runs as the customer: the customer\'s token is exchanged and the result of the exchange is what the system gets', async () => {
  const made = await asCaller(WITH_OWN);
  const outcome = await made.request({ principal: customer() });

  assert.equal(outcome.status, 'executed');
  assert.deepEqual(made.identity.exchanges, [{ principal: 'cust-7', audience: 'https://orders.demo-shop.example' }]);
  const [call] = made.system.calls;
  assert.equal(call?.headers['authorization'], 'Bearer delegated-token-1');
  assert.equal(call?.headers['x-api-key'], 'orders-system-credential-1', 'the connector may identify itself beside the caller, in its own header');
  const kept = everythingKept(made, [outcome]);
  for (const secret of ['delegated-token-1', 'customer-own-token-1', 'orders-system-credential-1']) assert.equal(kept.includes(secret), false, secret);
});

test('the customer\'s own agent may lend the customer\'s identity; nobody else may', async () => {
  const made = await asCaller();
  const agent = customer({ kind: 'external_agent', id: 'agent-of-cust-7', responsible: { kind: 'customer', id: 'cust-7' } });
  assert.equal((await made.request({ principal: agent })).status, 'executed');
  assert.equal(made.system.calls[0]?.headers['authorization'], 'Bearer delegated-token-1');
});

test('without the caller\'s credential the call does not happen, and the connector\'s own credential is never used instead', async () => {
  const stored = JSON.parse(JSON.stringify(customer())) as Principal;
  assert.equal(stored.subjectToken as unknown, '[secret]', 'a principal that was stored carries no token');
  const callers: readonly (readonly [string, Principal | undefined])[] = [
    ['no caller is present', undefined],
    ['the caller has no token', customer({ subjectToken: undefined as never })],
    ['the principal came back from storage', stored],
    ['the caller is another customer', customer({ id: 'cust-8' })],
    ['the caller is staff', customer({ kind: 'staff', id: 'staff-1' })],
    ['the caller is an agent of someone else', customer({ kind: 'external_agent', id: 'agent-x', responsible: { kind: 'customer', id: 'cust-8' } })],
    ['the caller is an agent nobody stands behind', customer({ kind: 'external_agent', id: 'agent-y' })],
    ['the caller is an agent a member of staff stands behind', customer({ kind: 'external_agent', id: 'agent-z', responsible: { kind: 'staff', id: 'cust-7' } })],
    ['the caller belongs to another tenant', customer({ tenantId: HOTEL as TenantId })],
  ];
  for (const [what, principal] of callers) {
    // The connector has a credential of its own that the system would accept: it must not be what the call falls back to.
    const made = await asCaller(WITH_OWN);
    const outcome = await made.request(principal ? { principal } : {});
    assert.equal(stageOf(made, outcome), 'binding/refused/credential_missing', what);
    assert.equal(made.system.calls.length, 0, `${what}: nothing was sent`);
    assert.equal(made.identity.exchanges.length, 0, `${what}: nothing was exchanged`);
    assert.equal(made.secrets.asked.length, 0, `${what}: the connector's own credential was not fetched`);
  }
});

test('an exchange that fails, or answers for another system, is a missing credential too', async () => {
  const made = await asCaller();
  made.identity.exchange = () => Promise.reject(new Error('token service said: bad token customer-own-token-1'));
  const refused = await made.request({ principal: customer() });
  assert.equal(stageOf(made, refused), 'binding/refused/credential_missing');

  made.identity.exchange = () => ({ token: new SecretValue('delegated-token-2'), audience: 'https://another.example', expiresAt: iso(START + 1000) });
  assert.equal(stageOf(made, await made.request({ principal: customer() })), 'binding/refused/credential_missing');
  made.identity.exchange = () => ({ token: 'delegated-token-3', audience: 'https://orders.demo-shop.example' }) as never;
  assert.equal(stageOf(made, await made.request({ principal: customer() })), 'binding/refused/credential_missing');
  assert.equal(made.system.calls.length, 0);
  assert.equal(everythingKept(made, [refused]).includes('customer-own-token-1'), false);
});

test('a binding may ask for the caller too, and a connector that names no audience cannot serve it', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, settings: { runAs: 'caller' } });
  assert.equal(stageOf(made, await made.request({ principal: customer() })), 'binding/refused/credential_missing');
  assert.equal(made.system.calls.length, 0);
});

test('a connector whose own credential would share the header of the caller\'s refuses rather than choose', async () => {
  const made = await asCaller({ ...AS_CALLER, credentialRef: 'env:ORDERS_TOKEN' as SecretRef });
  assert.equal(stageOf(made, await made.request({ principal: customer() })), 'binding/refused/credential_missing');
  assert.equal(made.system.calls.length, 0);
});

test('a confirmed write runs as whoever answers: the pending action holds no token', async () => {
  const made = await asCaller();
  made.packs.actions.set(REFUND.id, REFUND);
  const asked = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '10.00' }, principal: customer() });
  const token = tokenOf(asked);
  assert.equal(made.storage.dump().includes('customer-own-token-1'), false);
  assert.equal(made.identity.exchanges.length, 0, 'nothing is exchanged before the answer');

  // The answer arrives in a turn that carries the customer's sign-in: that is the caller.
  const done = await made.confirm(token, { principal: customer({ subjectToken: new SecretValue('customer-own-token-2') }) });
  assert.equal(done.status, 'executed');
  assert.equal(made.system.calls[0]?.headers['authorization'], 'Bearer delegated-token-1');

  // An answer without one cannot run as the caller, and the token is used up.
  const other = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '11.00' }, principal: customer() });
  const refused = await made.confirm(tokenOf(other));
  assert.equal(stageOf(made, refused), 'binding/refused/credential_missing');
  assert.equal(made.system.posts(), 1);
});

test('whatever cannot carry the caller\'s credential refuses a binding that must run as the caller: it never runs as itself instead', async () => {
  const ran: string[] = [];
  const outbound = createOutbound({});
  const plain: ConnectorAdapter = { kind: 'legacy', supportsWrite: false, invoke: async () => (ran.push('legacy adapter'), { data: {}, truncated: false }), discover: async () => [], health: async () => ({ ok: true, latencyMs: 0, checkedAt: iso(START) }) };
  const further: ActionExecutor = { kind: 'mcp', execute: async () => (ran.push('further executor'), { data: {}, target: 'mcp:x', startedAt: iso(START), finishedAt: iso(START) }) };
  const gateway = {
    connectors: { outbound, postgres: async () => (ran.push('database'), { query: async () => ({ rows: [] }), end: async () => undefined }), adapters: [plain] },
    hooks: { own: async () => (ran.push('hook'), {}) },
    executors: [further],
  };
  const database: ConnectorDef = { ...CONNECTOR, kind: 'postgres', location: 'orders', credentialRef: 'env:ORDERS_DB' as SecretRef, settings: { queries: { getOrder: { sql: 'select 1' } } } };
  const asCallerOf = (connector: ConnectorDef): ConnectorDef => ({ ...connector, settings: { ...connector.settings, runAs: 'caller', audience: 'https://orders.demo-shop.example' } });
  const bySetting = { ...LOOKUP_BINDING, settings: { runAs: 'caller' } };
  const cases: readonly (readonly [string, ConnectorDef | undefined, ActionBinding])[] = [
    ['a database connector that says so itself, with a credential of its own', asCallerOf(database), LOOKUP_BINDING],
    ['a database connector under a binding that says so', database, bySetting],
    ['an adapter with only the kernel\'s contract', asCallerOf({ ...CONNECTOR, kind: 'legacy' }), LOOKUP_BINDING],
    ['a pack hook', undefined, { ...bySetting, target: { kind: 'pack', ref: 'own' } }],
    ['an executor of a further kind', undefined, { ...bySetting, target: { kind: 'mcp', ref: 'tool' } }],
  ];
  for (const [name, connector, binding] of cases) {
    const made = bench({ gateway });
    made.secrets.values.set('env:ORDERS_DB', 'postgres://svc:own-password@93.184.216.34/orders');
    if (connector) await made.installConnector(connector);
    await made.installBinding(binding);
    // With the customer present and without: the refusal does not depend on there being a token to drop.
    for (const principal of [customer(), undefined]) {
      const outcome = await made.request(principal ? { principal } : {});
      assert.equal(stageOf(made, outcome), 'binding/refused/credential_missing', name);
    }
    assert.deepEqual(made.identity.exchanges, [], `${name}: no token was exchanged only to be dropped`);
  }
  assert.deepEqual(ran, [], 'nothing ran under an identity of its own');

  // The same targets run when nothing asks for the caller\'s identity.
  const made = bench({ gateway });
  await made.installBinding({ ...LOOKUP_BINDING, target: { kind: 'pack', ref: 'own' } });
  assert.equal((await made.request()).status, 'executed');
  assert.deepEqual(ran, ['hook']);
});
