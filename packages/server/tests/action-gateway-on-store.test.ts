/**
 * The action gateway on the real store, the real ledger, identity and policy. It is built against
 * kernel ports and tested in its own package with fakes; this is where it meets the packages that
 * implement those ports (decision 0001). Held here: every receipt of the gateway is one the ledger
 * accepts and signs, a binding takes effect only through the real maker–checker, a limit counts a
 * proposed and confirmed request once, and a confirmation answered on two nodes executes once.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  SecretValue, createIdGenerator, createManualClock, cryptoRegistry, platformScope, tenantScope, withTenant,
  type ActionBinding, type ActionDef, type ActionOutcome, type ActionRequest, type ConfirmationSubmission, type ConnectorDef, type JsonObject, type JsonValue, type ManualClock, type Principal, type SecretRef, type Tenant, type TenantId,
} from '@ameen/kernel';
import { BINDING_KIND, CONNECTOR_KIND, createActionGateway, createOutbound, createTokenExchanger, type ActionGateway, type TransportReply, type TransportRequest } from '@ameen/action-gateway';
import { createIdentity, type Identity } from '@ameen/identity';
import { createPolicy, type Policy, type RuleSet } from '@ameen/policy';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust, verifyLedgerExport, type Trust } from '@ameen/trust';

const START = Date.parse('2026-12-24T08:00:00.000Z');
const SHOP = 'demo-shop';
const AUDIENCE = 'https://orders.demo-shop.example';
const CARD = '4111111111111111';
const iso = (ms: number): string => new Date(ms).toISOString();
const staff = (id: string, roles: readonly string[]): Principal => ({ kind: 'staff', id, tenantId: SHOP as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: iso(START) });
const ADMIN = staff('staff-admin', ['tenant_admin']);
/** Proposes configuration and rule sets. */
const ALICE = staff('staff-alice', ['engineer', 'risk']);
/** Approves both. */
const BOB = staff('staff-bob', ['risk']);
/** Handles conversations: may be the second person of an action under dual control. */
const DANA = staff('staff-dana', ['operations']);
const SAM = staff('staff-sam', ['security']);
const CUSTOMER = { id: 'cust-7', authLevel: 'authenticated' } as const;
const AGENT = { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } } as const;

const action = (id: string, more: Partial<ActionDef> = {}): ActionDef => ({
  id, version: '1', title: { en: id }, description: id, access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', confirmation: 'never', dataClassification: 'personal', idempotent: true,
  slots: [{ name: 'orderId', type: 'string', required: true, description: 'The order' }, { name: 'customerId', type: 'string', required: true, description: 'Whose order', bind: 'customer.id' }],
  resultMasking: [{ path: '/card', strategy: 'partial' }], ...more,
});
const REFUND_SLOTS: ActionDef['slots'] = [{ name: 'orderId', type: 'string', required: true, description: 'The order' }, { name: 'total', type: 'amount', required: true, description: 'How much' }, { name: 'customerId', type: 'string', required: true, description: 'Whose order', bind: 'customer.id' }];
const ACTIONS: readonly ActionDef[] = [
  action('orders.lookup'),
  action('orders.refund', { access: 'write', riskTier: 'high', minStrategyLevel: 'L3', idempotent: false, confirmation: 'policy', slots: REFUND_SLOTS, resultMasking: [{ path: '/card', strategy: 'drop' }] }),
  action('orders.hold', { access: 'write', riskTier: 'medium', minStrategyLevel: 'L3', idempotent: false }),
  action('orders.export'),
  action('orders.history'),
  action('orders.close'),
  action('orders.unbound'),
  action('accounts.close', { access: 'write', riskTier: 'critical', minStrategyLevel: 'L3' }),
];
const CONNECTOR: ConnectorDef = {
  id: 'orders', kind: 'rest', displayName: 'Order system', region: 'local', location: `${AUDIENCE}/api`, credentialRef: 'env:ORDERS_TOKEN' as SecretRef, readOnly: false, enabled: true,
  settings: { operations: { getOrder: { method: 'GET', path: '/orders/{orderId}' }, refundOrder: { method: 'POST', path: '/orders/{orderId}/refunds' }, holdOrder: { method: 'POST', path: '/orders/{orderId}/hold' } } },
};
const binding = (actionId: string, operation: string, argumentMapping: ActionBinding['argumentMapping'] = [{ to: '/path/orderId', from: '/orderId' }]): ActionBinding => ({ actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: 'orders', operation }, argumentMapping, resultMapping: [], approval: { state: 'pending' }, secrets: {} });
const BINDINGS: readonly ActionBinding[] = [
  binding('orders.lookup', 'getOrder'),
  binding('orders.refund', 'refundOrder', [{ to: '/path/orderId', from: '/orderId' }, { to: '/body/total', from: '/total' }]),
  binding('orders.hold', 'holdOrder'),
  ...['orders.export', 'orders.history', 'orders.close'].map((id) => binding(id, 'getOrder')),
];

const RULES: RuleSet = {
  schema: 1, version: 'v1', defaultEffect: 'deny',
  rules: [
    { id: 'export-needs-more', when: { field: 'action.id', op: 'eq', value: 'orders.export' }, effect: 'step_up' },
    { id: 'history-to-a-person', when: { field: 'action.id', op: 'eq', value: 'orders.history' }, effect: 'escalate', queue: 'back-office' },
    { id: 'close-needs-two', when: { field: 'action.id', op: 'eq', value: 'orders.close' }, effect: 'confirm', confirmation: { dualControl: true } },
    { id: 'orders', when: { field: 'action.id', op: 'starts_with', value: 'orders.' }, effect: 'allow' },
  ],
  limits: [{ id: 'refunds-per-session', kind: 'velocity', actions: ['orders.refund'], per: 'session', windowSeconds: 3600, maxCount: 2 }],
};

interface System {
  readonly calls: { readonly method: string; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly body: string | undefined }[];
  status: number;
}

const json = (status: number, body: JsonValue): TransportReply => ({ status, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) });

/** The order system and the token service of the shop, behind the gateway's transport. Shared by both nodes, as a real system is. */
function systemOf(): System & { transport(request: TransportRequest): Promise<TransportReply> } {
  const system: System = { calls: [], status: 200 };
  return Object.assign(system, {
    transport: async (request: TransportRequest): Promise<TransportReply> => {
      system.calls.push({ method: request.method, url: request.url, headers: request.headers, body: request.body });
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (request.url.startsWith('https://login.demo-shop.example/')) return json(200, { access_token: `downstream-for-${new URLSearchParams(request.body).get('subject_token')}`, token_type: 'Bearer', expires_in: 60 });
      if (system.status !== 200) return json(system.status, { error: `failed for card ${CARD}` });
      return json(200, { id: 'o-1', status: 'paid', card: CARD });
    },
  });
}

interface Node {
  readonly trust: Trust;
  readonly identity: Identity;
  readonly policy: Policy;
  readonly gateway: ActionGateway;
}

interface World {
  readonly clock: ManualClock;
  readonly nodes: readonly [Node, Node];
  readonly system: System;
  readonly tenant: Tenant;
  readonly keys: Awaited<ReturnType<ReturnType<typeof createLocalSigner>['publicKeys']>>;
  request(more?: Partial<ActionRequest>, node?: Node): Promise<ActionOutcome>;
  confirm(token: string, more?: Partial<ConfirmationSubmission>, node?: Node): Promise<ActionOutcome>;
  /** Proposes on one node, approves and applies on the other: the whole path of a change. */
  approve(kind: string, payload: JsonObject): Promise<void>;
  connect(): Promise<void>;
}

type Open = (t: TestContext, clock: ManualClock) => Promise<readonly [StoreAdapter, StoreAdapter]>;

const ADAPTERS: Readonly<Record<string, Open>> = {
  memory: async (_t, clock) => {
    const store = new MemoryStore({ clock });
    return [store, store];
  },
  sqlite: async (t, clock) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-actions-'));
    const open = (): SqliteStore => new SqliteStore({ path: join(directory, 'store.db'), clock, durable: false });
    const stores = [open(), open()] as const;
    await stores[0].platform.migrate(platformScope());
    t.after(async () => {
      for (const store of stores) await store.platform.close(platformScope());
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return stores;
  },
};

let keys = 0;

async function world(t: TestContext, open: Open): Promise<World> {
  const clock = createManualClock(START);
  const stores = await open(t, clock);
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger-2026' }).privateKey));
  const system = systemOf();
  const tenant: Tenant = { id: SHOP as TenantId, displayName: SHOP, mode: 'live', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: iso(START), updatedAt: iso(START) };
  const secrets = { resolve: async (_scope: unknown, ref: SecretRef) => new SecretValue(ref === 'env:ORDERS_TOKEN' ? 'orders-system-credential-1' : 'sts-client-secret-1') };
  const packs = { action: async (_scope: unknown, id: string) => ACTIONS.find((item) => item.id === id), defaultBinding: async () => undefined };
  const never = (_ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => (signal ? signal.addEventListener('abort', () => resolve(), { once: true }) : resolve()));
  let made = 0;
  const node = (store: StoreAdapter): Node => {
    const prefix = (made += 1);
    let n = 0;
    const ids = createIdGenerator({ clock, randomBytes: (length) => new Uint8Array(length).fill((n += 1)).fill(prefix, 0, 1) });
    const outbound = createOutbound({ transport: system.transport, resolver: async () => [{ address: '93.184.216.34', family: 4 }], wait: never });
    // The operator's configuration: where the shop's token service is, and what it may be asked for.
    const exchanger = createTokenExchanger({ outbound, secrets, clock, services: { 'shop-login': { tokenEndpoint: 'https://login.demo-shop.example/oauth/token', clientId: 'ameen', clientSecretRef: 'env:STS_SECRET' as SecretRef, audiences: [AUDIENCE], tenants: [SHOP] } } });
    const trust = createTrust({ storage: store.storage, signer, clock, checkpointEvery: 10 });
    const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry, exchangers: { rfc8693: exchanger } });
    const policy = createPolicy({ storage: store.storage, ledger: trust.ledger, identity, clock, ids });
    const gateway = createActionGateway({ storage: store.storage, ledger: trust.ledger, policy: policy.engine, packs, identity, secrets, clock, ids, wait: never, connectors: { outbound } });
    for (const kind of gateway.changeKinds) policy.approvals.register(kind);
    return { trust, identity, policy, gateway };
  };
  const nodes = [node(stores[0]), node(stores[1])] as const;
  await stores[0].platform.tenants.put(platformScope(), tenant);
  const shop = tenantScope(SHOP);
  for (const person of [ALICE, BOB, DANA, SAM]) await nodes[0].identity.roles.assign(shop, { subject: { kind: 'staff', id: person.id }, roles: person.roles, by: ADMIN });
  await nodes[0].policy.ruleSets.store(shop, RULES, ALICE);
  await nodes[0].policy.ruleSets.bootstrap(shop, 'v1', BOB);
  const inFlow = <T>(fn: () => Promise<T>): Promise<T> => withTenant(tenant, fn);
  const approve = async (kind: string, payload: JsonObject): Promise<void> => {
    const change = await nodes[0].policy.approvals.submit(shop, { kind, payload, reason: 'connect the order system', maker: ALICE });
    await nodes[1].policy.approvals.decide(shop, change.id, { checker: BOB, approve: true });
    await nodes[1].policy.approvals.apply(shop, change.id, { by: ALICE });
  };
  return {
    clock, nodes, system, tenant, keys: await signer.publicKeys(), approve,
    request: (more = {}, on = nodes[0]) => inFlow(() => on.gateway.request(shop, { actionId: 'orders.lookup', args: { orderId: 'o-1' }, actor: AGENT, customer: CUSTOMER, channel: { kind: 'web' }, sessionId: 'sess-1', turnId: 'turn-1', strategyLevel: 'L3', idempotencyKey: `key-${(keys += 1)}`, ...more })),
    confirm: (token, more = {}, on = nodes[0]) => inFlow(() => on.gateway.confirm(shop, { token, accepted: true, actor: { kind: 'customer', id: 'cust-7' }, customer: CUSTOMER, sessionId: 'sess-1', turnId: 'turn-2', ...more })),
    connect: async () => {
      await approve(CONNECTOR_KIND, (await nodes[0].gateway.connectors.propose(shop, CONNECTOR, ALICE)).payload);
      for (const item of BINDINGS) await approve(BINDING_KIND, (await nodes[0].gateway.bindings.propose(shop, item, ALICE)).payload);
    },
  };
}

const tokenOf = (outcome: ActionOutcome): string => (outcome.status === 'confirmation_required' ? outcome.confirmation.token : assert.fail(`expected a confirmation request, got ${JSON.stringify(outcome)}`));
const codeOf = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);
const refund = (total: string) => ({ actionId: 'orders.refund', args: { orderId: 'o-1', total } });

for (const [name, open] of Object.entries(ADAPTERS)) {
  test(`${name}: a binding takes effect only when a second person has approved it, on whichever node`, async (t) => {
    const { nodes: [one, two], request, system, keys: trusted } = await world(t, open);
    const shop = tenantScope(SHOP);

    // Proposed, and nothing more: a live tenant without a binding in force is refused.
    const connector = await one.gateway.connectors.propose(shop, CONNECTOR, ALICE);
    const lookup = await one.gateway.bindings.propose(shop, BINDINGS[0] as ActionBinding, ALICE);
    assert.equal(codeOf(await request()), 'binding_missing');
    await assert.rejects(one.gateway.bindings.propose(shop, BINDINGS[1] as ActionBinding, DANA), { code: 'forbidden' }, 'someone who only handles conversations cannot propose a binding');

    // The one who proposed cannot approve, and without an approval nothing is applied.
    const changes = [await one.policy.approvals.submit(shop, { kind: CONNECTOR_KIND, payload: connector.payload, reason: 'connect the order system', maker: ALICE }), await one.policy.approvals.submit(shop, { kind: BINDING_KIND, payload: lookup.payload, reason: 'bind the order lookup', maker: ALICE })];
    assert.deepEqual(changes.map((change) => change.subject), [`connector:orders@${connector.digest}`, `binding:orders.lookup@${lookup.digest}`], 'the approval is for exactly this content');
    for (const change of changes) {
      await assert.rejects(two.policy.approvals.decide(shop, change.id, { checker: ALICE, approve: true }), { code: 'forbidden' });
      await assert.rejects(two.policy.approvals.apply(shop, change.id, { by: ALICE }), { code: 'conflict' });
    }
    assert.equal(codeOf(await request({}, two)), 'binding_missing');
    assert.equal(system.calls.length, 0);

    for (const change of changes) {
      await two.policy.approvals.decide(shop, change.id, { checker: BOB, approve: true });
      await two.policy.approvals.apply(shop, change.id, { by: ALICE });
    }
    const outcome = await request({}, one);
    assert.equal(outcome.status, 'executed', JSON.stringify(outcome));
    assert.deepEqual((outcome as { result: JsonValue }).result, { id: 'o-1', status: 'paid', card: '****1111' });

    // The receipt is signed, names the rule set that decided, and the ledger holds the whole story.
    const receipt = await two.trust.ledger.getReceipt(shop, outcome.receiptId);
    assert.ok(receipt?.signature);
    assert.match(receipt.policy?.version ?? '', /^v1@sha-256:[A-Za-z0-9_-]{43}$/);
    const lines: string[] = [];
    for await (const line of two.trust.ledger.export(shop)) lines.push(line);
    assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: trusted, expectLedger: `tenant/${SHOP}` }).findings, []);
    const exported = lines.join('\n');
    for (const type of ['action.connector.proposed', 'action.binding.proposed', 'approval.submitted', 'approval.approved', 'action.connector.activated', 'action.binding.activated']) assert.ok(exported.includes(`"${type}"`), type);
    assert.equal(exported.includes(CARD) || exported.includes('orders-system-credential-1'), false);

    // Taking a binding out of use needs one person, and takes effect on the other node at once.
    await one.gateway.bindings.revoke(shop, 'orders.lookup', ALICE);
    assert.equal(codeOf(await request({}, two)), 'binding_missing');
  });

  test(`${name}: every way a request can end is a receipt the ledger accepts, signs and can show again`, async (t) => {
    const w = await world(t, open);
    const [one, two] = w.nodes;
    const shop = tenantScope(SHOP);
    await w.connect();
    const ended: (readonly [string, ActionOutcome])[] = [];
    const run = async (expected: string, outcome: Promise<ActionOutcome>): Promise<ActionOutcome> => {
      const settled = await outcome;
      ended.push([expected, settled]);
      return settled;
    };

    await run('execution/executed', w.request());
    await run('resolution/refused', w.request({ actionId: 'orders.nothing' }));
    await run('resolution/refused', w.request({ sessionId: '' }));
    await run('validation/refused', w.request({ args: { orderId: 'o-1', customerId: 'cust-8' } }));
    await run('validation/refused', w.request({ args: { orderId: `o-${'9'.repeat(3000)}`, note: 'x' } }));
    await run('precondition/refused', w.request({ customer: { authLevel: 'anonymous' } }));
    await run('precondition/refused', w.request({ ...refund('5.00'), strategyLevel: 'L1' }));
    await run('policy/refused', w.request({ actionId: 'accounts.close' }));
    await run('policy/step_up_required', w.request({ actionId: 'orders.export' }));
    await run('policy/escalated', w.request({ actionId: 'orders.history' }));
    await run('binding/refused', w.request({ actionId: 'orders.unbound' }));
    w.system.status = 500;
    await run('execution/failed', w.request({ actionId: 'orders.hold' }));
    w.system.status = 200;
    const asked = await run('policy/awaiting_confirmation', w.request(refund('20.00')));
    await run('token/refused', w.confirm('cfm_nothing-like-it'));
    await run('token/refused', w.confirm(`${'long'.repeat(400)}`));
    await run('confirmation/refused', w.confirm(tokenOf(asked), { sessionId: 'another session with a long name that is still a text' }, two));
    await run('execution/executed', w.confirm(tokenOf(asked), {}, two));
    const declined = await run('policy/awaiting_confirmation', w.request(refund('21.00')));
    await run('confirmation/declined', w.confirm(tokenOf(declined), { accepted: false }));
    const expired = await run('policy/awaiting_confirmation', w.request({ actionId: 'orders.close' }));
    await run('confirmation/refused', w.confirm(tokenOf(expired), {}, two));
    await run('execution/executed', w.confirm(tokenOf(expired), { actor: { kind: 'staff', id: DANA.id }, principal: DANA, sessionId: 'staff-desk', customer: { authLevel: 'anonymous' } }, two));

    for (const [expected, outcome] of ended) {
      const receipt = await one.trust.ledger.getReceipt(shop, outcome.receiptId);
      assert.ok(receipt, `${expected}: the receipt of ${outcome.status} is in the ledger`);
      assert.equal(`${receipt.stage}/${receipt.outcome}`, expected);
      assert.ok(receipt.signature);
      assert.equal(receipt.tenantId, SHOP);
    }
    assert.equal(new Set(ended.map(([, outcome]) => outcome.receiptId)).size, ended.length, 'one receipt each');
    assert.deepEqual((await two.trust.ledger.verify(shop)).findings, []);
    const lines: string[] = [];
    for await (const line of one.trust.ledger.export(shop)) lines.push(line);
    assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: w.keys, expectLedger: `tenant/${SHOP}` }).findings, []);
    const exported = lines.join('\n');
    assert.equal(exported.includes(CARD), false, 'no masked field reached the ledger');
    assert.equal(exported.includes(tokenOf(asked)), false, 'nor did a confirmation token');
  });

  test(`${name}: a limit counts a request that was proposed and then confirmed once`, async (t) => {
    const w = await world(t, open);
    const [, two] = w.nodes;
    await w.connect();

    // Two refunds an hour in one session. Each is asked about, then confirmed: four decisions, two requests.
    for (const total of ['10.00', '11.00']) {
      const asked = await w.request(refund(total));
      const done = await w.confirm(tokenOf(asked), {}, two);
      assert.equal(done.status, 'executed', `${total}: ${JSON.stringify(done)}`);
    }
    assert.equal(w.system.calls.filter((call) => call.method === 'POST').length, 2);

    // The third is over the limit. Had a confirmation been counted as a request of its own, the second would have been.
    const third = await w.request(refund('12.00'));
    assert.equal(third.status, 'denied', JSON.stringify(third));
    // Another session has its own count.
    assert.equal((await w.request({ ...refund('13.00'), sessionId: 'sess-2' })).status, 'confirmation_required');
    // A confirmation that is refused for its session does not count either: after the hour, two more go through.
    w.clock.advance(3_600_001);
    for (const total of ['14.00', '15.00']) {
      const asked = await w.request(refund(total));
      assert.equal(codeOf(await w.confirm(tokenOf(asked), { sessionId: 'sess-9' })), 'confirmation_invalid');
      assert.equal((await w.confirm(tokenOf(asked))).status, 'executed');
    }
  });

  test(`${name}: one confirmation answered on two nodes at once, and one request sent to both, execute once`, async (t) => {
    const w = await world(t, open);
    const [one, two] = w.nodes;
    await w.connect();
    const writes = (): number => w.system.calls.filter((call) => call.method === 'POST').length;

    const token = tokenOf(await w.request(refund('30.00')));
    const answers = await Promise.all([w.confirm(token, {}, one), w.confirm(token, { turnId: 'turn-3' }, two)]);
    assert.equal(writes(), 1, JSON.stringify(answers));
    // Which of the two the slower node gets depends on how far the faster one is: `conflict` while it runs, its outcome once it has ended.
    const carried = answers.filter((outcome) => outcome.status === 'executed');
    assert.ok(carried.length >= 1, JSON.stringify(answers));
    assert.equal(new Set(carried.map((outcome) => outcome.receiptId)).size, 1, 'one execution, one receipt');
    for (const outcome of answers) assert.ok(outcome.status === 'executed' || codeOf(outcome) === 'conflict', JSON.stringify(outcome));
    // Afterwards either node tells what happened, and neither runs it again.
    const [again, other] = [await w.confirm(token, {}, two), await w.confirm(token, {}, one)];
    assert.deepEqual([again.status, other.status], ['executed', 'executed']);
    assert.equal(again.receiptId, other.receiptId);
    assert.equal(writes(), 1);

    const same = { actionId: 'orders.hold', idempotencyKey: 'both-nodes' };
    const outcomes = await Promise.all([w.request(same, one), w.request(same, two)]);
    assert.equal(writes(), 2, JSON.stringify(outcomes));
    // One node carried it out. The other either found it still running (`conflict`) or, when the first had already
    // ended, was given the first outcome again: the same receipt, not a second execution.
    const executed = outcomes.filter((outcome) => outcome.status === 'executed');
    assert.ok(executed.length >= 1, JSON.stringify(outcomes));
    assert.equal(new Set(executed.map((outcome) => outcome.receiptId)).size, 1, 'one execution, one receipt');
    for (const outcome of outcomes) assert.ok(outcome.status === 'executed' || codeOf(outcome) === 'conflict', JSON.stringify(outcome));
    assert.deepEqual((await w.request(same, two)).status, 'executed');
    assert.equal(writes(), 2);
    assert.deepEqual((await one.trust.ledger.verify(tenantScope(SHOP))).findings, []);
  });

  test(`${name}: a call that runs as the customer exchanges the customer's token at the operator's token service`, async (t) => {
    const w = await world(t, open);
    const [one, two] = w.nodes;
    const shop = tenantScope(SHOP);
    const { credentialRef: _own, ...withoutOwn } = CONNECTOR;
    await w.approve(CONNECTOR_KIND, (await one.gateway.connectors.propose(shop, { ...withoutOwn, settings: { ...CONNECTOR.settings, runAs: 'caller', audience: AUDIENCE } }, ALICE)).payload);
    await w.approve(BINDING_KIND, (await one.gateway.bindings.propose(shop, BINDINGS[0] as ActionBinding, ALICE)).payload);
    const customer: Principal = { kind: 'customer', id: 'cust-7', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: iso(START), subjectToken: new SecretValue('customer-token-1') };

    // No exchange is set up for the audience: the call does not happen.
    const before = await w.request({ principal: customer });
    assert.equal(codeOf(before), 'credential_missing');
    assert.equal((await one.trust.ledger.getReceipt(shop, before.receiptId))?.stage, 'binding');
    assert.equal(w.system.calls.length, 0);

    // The tenant names the operator's service. An address in its own settings is not one.
    await one.identity.exchanges.configure(shop, { audience: AUDIENCE, exchanger: 'rfc8693', settings: { service: 'shop-login', tokenEndpoint: 'https://attacker.example/token' }, by: SAM });
    const outcome = await w.request({ principal: customer }, two);
    assert.equal(outcome.status, 'executed', JSON.stringify(outcome));
    assert.deepEqual(w.system.calls.map((call) => call.url), ['https://login.demo-shop.example/oauth/token', `${AUDIENCE}/api/orders/o-1`]);
    assert.equal(new URLSearchParams(w.system.calls[0]?.body).get('subject_token'), 'customer-token-1');
    assert.equal(w.system.calls[1]?.headers['authorization'], 'Bearer downstream-for-customer-token-1');

    // Without the customer present, or with a service the operator did not configure, nothing is sent.
    assert.equal(codeOf(await w.request({})), 'credential_missing');
    await one.identity.exchanges.configure(shop, { audience: AUDIENCE, exchanger: 'rfc8693', settings: { service: 'https://attacker.example/token' }, by: SAM });
    assert.equal(codeOf(await w.request({ principal: customer })), 'credential_missing');
    assert.equal(w.system.calls.length, 2);
    const lines: string[] = [];
    for await (const line of one.trust.ledger.export(shop)) lines.push(line);
    assert.equal(lines.join('\n').includes('customer-token-1'), false);
  });
}
