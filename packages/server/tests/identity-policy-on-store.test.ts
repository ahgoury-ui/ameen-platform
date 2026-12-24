/**
 * Identity and policy on the real store and the real ledger. Each is built against kernel ports and
 * tested in its own package with fakes; this is where they meet the packages that implement those
 * ports, and each other (decision 0001). One acceptance item of work package 04 is held here:
 * the policy version appears in receipts.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SecretValue, createIdGenerator, createManualClock, cryptoRegistry, platformScope, tenantScope, type ActionDef, type ManualClock, type PolicyDecision, type PolicyRequest, type Principal, type ReceiptBody, type Tenant, type TenantId } from '@ameen/kernel';
import { createIdentity, type Identity } from '@ameen/identity';
import { createPolicy, type Policy, type RuleSet } from '@ameen/policy';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust, verifyLedgerExport, type Trust } from '@ameen/trust';

const START = Date.parse('2026-12-24T08:00:00.000Z');
const SHOP = 'demo-shop';
const ISSUER = 'https://staff.demo-shop.example';
const staff = (tenantId: string, id: string, roles: readonly string[]): Principal => ({ kind: 'staff', id, tenantId: tenantId as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: new Date(START).toISOString() });
const ADMIN = staff(SHOP, 'staff-admin', ['tenant_admin']);
/** Staff of the platform's operator, signed in for one tenant: they bind host names and enter issuer names. */
const operator = (tenantId: string): Principal => staff(tenantId, 'platform:op-1', ['platform:owner']);
const iso = (ms: number): string => new Date(ms).toISOString();
const b64 = (text: string): string => Buffer.from(text).toString('base64url');

interface Node {
  readonly trust: Trust;
  readonly identity: Identity;
  readonly policy: Policy;
}

interface World {
  readonly clock: ManualClock;
  readonly nodes: readonly [Node, Node];
  readonly stores: readonly [StoreAdapter, StoreAdapter];
  readonly keys: Awaited<ReturnType<ReturnType<typeof createLocalSigner>['publicKeys']>>;
  /** Signs a member of staff in on a node, with a fresh token. */
  signIn(subject: string, node?: Node): Promise<Principal>;
}

type Open = (t: TestContext, clock: ManualClock) => Promise<readonly [StoreAdapter, StoreAdapter]>;

const ADAPTERS: Readonly<Record<string, Open>> = {
  memory: async (_t, clock) => {
    const store = new MemoryStore({ clock });
    return [store, store];
  },
  sqlite: async (t, clock) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-identity-'));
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

function tenant(id: string, status: Tenant['status'] = 'active'): Tenant {
  return { id: id as TenantId, displayName: id, mode: 'demo', status, residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: iso(START), updatedAt: iso(START) };
}

async function world(t: TestContext, open: Open): Promise<World> {
  const clock = createManualClock(START);
  const stores = await open(t, clock);
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger-2026' }).privateKey));
  let made = 0;
  const node = (store: StoreAdapter): Node => {
    const trust = createTrust({ storage: store.storage, signer, clock, checkpointEvery: 10 });
    const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
    const prefix = (made += 1);
    let n = 0;
    const ids = createIdGenerator({ clock, randomBytes: (length) => new Uint8Array(length).fill((n += 1)).fill(prefix, 0, 1) });
    return { trust, identity, policy: createPolicy({ storage: store.storage, ledger: trust.ledger, identity, clock, ids }) };
  };
  const nodes = [node(stores[0]), node(stores[1])] as const;
  for (const id of [SHOP, 'demo-hotel']) await stores[0].platform.tenants.put(platformScope(), tenant(id));
  // The tenant's staff sign in with tokens of the tenant's own issuer; its key pair comes from the registry.
  const pair = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'staff-1' });
  const x = Buffer.from(cryptoRegistry.exportPublicKey(pair.publicKey).spki, 'base64url').subarray(12).toString('base64url');
  const shop = tenantScope(SHOP);
  await nodes[0].identity.issuers.put(shop, { issuer: ISSUER, audiences: ['ameen'], algorithms: ['EdDSA'], jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid: 'staff-1' }] }, subjectKind: 'staff' }, operator(SHOP));
  for (const subject of ['staff-alice', 'staff-bob', 'staff-carol']) await nodes[0].identity.roles.assign(shop, { subject: { kind: 'staff', id: subject }, roles: ['risk'], by: ADMIN });
  let tokens = 0;
  const signIn = async (subject: string, on: Node = nodes[0]): Promise<Principal> => {
    const claims = { iss: ISSUER, aud: 'ameen', sub: subject, iat: clock.now() / 1000, exp: clock.now() / 1000 + 600, jti: String((tokens += 1)) };
    const input = `${b64(JSON.stringify({ alg: 'EdDSA', kid: 'staff-1' }))}.${b64(JSON.stringify(claims))}`;
    const credential = { kind: 'bearer', token: new SecretValue(`${input}.${cryptoRegistry.sign(pair.privateKey, input).value}`) } as const;
    assert.equal(await on.identity.resolveTenant({ credential }), SHOP);
    return on.identity.authenticate(shop, credential);
  };
  return { clock, nodes, stores, keys: await signer.publicKeys(), signIn };
}

const rules = (version: string, limits: RuleSet['limits'] = []): RuleSet => ({ schema: 1, version, rules: [{ id: 'writes', when: { field: 'action.access', op: 'eq', value: 'write' }, effect: 'allow' }], limits });

const ACTION: ActionDef = {
  id: 'orders.refund', version: '1', title: { en: 'Refund an order' }, description: 'Refunds an order', access: 'write', riskTier: 'medium', minStrategyLevel: 'L3', maxAutonomy: 'L3',
  slots: [{ name: 'total', type: 'amount', required: true, description: 'How much' }], confirmation: 'policy', resultMasking: [], dataClassification: 'personal', idempotent: false,
};

function request(clock: ManualClock, requestId: string): PolicyRequest {
  return { action: ACTION, args: { total: '120.00', currency: 'AED', orderId: 'o-1' }, actor: { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } }, customer: { id: 'cust-7', authLevel: 'authenticated' }, channel: { kind: 'web' }, sessionId: 'sess-1', strategyLevel: 'L3', at: iso(clock.now()), requestId };
}

/** The receipt the action gateway writes for an allowed and executed request: the decision goes in as it was given. */
function receiptOf(id: string, decision: PolicyDecision & { effect: 'allow' }): ReceiptBody {
  const digest = (text: string) => cryptoRegistry.hash('sha-256', text);
  const at = decision.decidedAt;
  return {
    id, schemaVersion: 1, tenantId: SHOP as TenantId, actor: { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } }, sessionId: 'sess-1', turnId: 'turn-1',
    timings: { requestedAt: at, recordedAt: at, durationMs: 40 }, requestedActionId: ACTION.id, argumentHash: digest('{}'), stage: 'execution', outcome: 'executed',
    action: { id: ACTION.id, version: ACTION.version, access: ACTION.access, riskTier: ACTION.riskTier },
    policy: { version: decision.policyVersion, effect: decision.effect, reasons: decision.reasons, decidedAt: decision.decidedAt },
    execution: { kind: 'connector', target: 'orders-api/refund', bindingSource: 'tenant', bindingVersion: '1', startedAt: at, finishedAt: at },
    resultHash: digest('{"refunded":true}'),
  };
}

async function exportOf(trust: Trust): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of trust.ledger.export(tenantScope(SHOP))) lines.push(line);
  return lines;
}

async function allowed(node: Node, clock: ManualClock, requestId: string): Promise<PolicyDecision & { effect: 'allow' }> {
  const decision = await node.policy.engine.decide(tenantScope(SHOP), request(clock, requestId));
  assert.equal(decision.effect, 'allow', JSON.stringify(decision.reasons));
  return decision as PolicyDecision & { effect: 'allow' };
}

for (const [name, open] of Object.entries(ADAPTERS)) {
  test(`${name}: the policy version appears in receipts, and changes when the rule set does`, async (t) => {
    const { nodes: [one, two], clock, keys, signIn } = await world(t, open);
    const shop = tenantScope(SHOP);
    const [alice, bob] = [await signIn('staff-alice'), await signIn('staff-bob', two)];
    const v1 = await one.policy.ruleSets.store(shop, rules('v1'), alice);
    await one.policy.ruleSets.bootstrap(shop, 'v1', bob);

    const first = await allowed(one, clock, 'req-1');
    assert.equal(first.policyVersion, `v1@${v1.digest}`);
    assert.match(first.policyVersion, /^v1@sha-256:[A-Za-z0-9_-]{43}$/);
    await one.trust.ledger.writeReceipt(shop, receiptOf('rcp-1', first));
    const stored = await two.trust.ledger.getReceipt(shop, 'rcp-1');
    assert.equal(stored?.policy?.version, first.policyVersion, 'the signed receipt names the rule set that decided');

    const v2 = await two.policy.ruleSets.store(shop, { ...rules('v2'), description: 'second' }, alice);
    const change = await two.policy.ruleSets.requestActivation(shop, { version: 'v2', reason: 'new rules for the season', maker: alice });
    await one.policy.approvals.decide(shop, change.id, { checker: bob, approve: true });
    await two.policy.approvals.apply(shop, change.id, { by: alice });
    const second = await allowed(one, clock, 'req-2');
    assert.equal(second.policyVersion, `v2@${v2.digest}`, 'the other node decides under the new rule set at once');
    await one.trust.ledger.writeReceipt(shop, receiptOf('rcp-2', second));
    assert.equal((await one.trust.ledger.getReceipt(shop, 'rcp-2'))?.policy?.version, `v2@${v2.digest}`);
    assert.equal((await one.trust.ledger.getReceipt(shop, 'rcp-1'))?.policy?.version, `v1@${v1.digest}`, 'an old receipt keeps the version it was decided under');

    const lines = await exportOf(two.trust);
    assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: keys, expectLedger: `tenant/${SHOP}` }).findings, []);
    const exported = lines.join('\n');
    assert.ok(exported.includes(first.policyVersion) && exported.includes(second.policyVersion), 'both versions are in the exported evidence');
    for (const type of ['policy.rule_set.stored', 'policy.rule_set.bootstrapped', 'approval.submitted', 'approval.approved', 'policy.rule_set.activated', 'identity.roles.assigned']) assert.ok(exported.includes(`"${type}"`), type);
  });

  test(`${name}: the maker cannot approve their own change, and of two checkers on two nodes one decides`, async (t) => {
    const { nodes: [one, two], clock, signIn } = await world(t, open);
    const shop = tenantScope(SHOP);
    const alice = await signIn('staff-alice');
    await one.policy.ruleSets.store(shop, rules('v1'), alice);
    await one.policy.ruleSets.bootstrap(shop, 'v1', await signIn('staff-bob'));
    await one.policy.ruleSets.store(shop, rules('v2'), alice);
    const change = await one.policy.ruleSets.requestActivation(shop, { version: 'v2', reason: 'new rules for the season', maker: alice });

    await assert.rejects(one.policy.approvals.decide(shop, change.id, { checker: alice, approve: true }), { code: 'forbidden' });
    await assert.rejects(two.policy.approvals.decide(shop, change.id, { checker: await signIn('staff-alice', two), approve: true }), { code: 'forbidden' }, 'a second sign-in is the same person');
    await assert.rejects(one.policy.approvals.apply(shop, change.id, { by: alice }), { code: 'conflict' }, 'and without an approval nothing is applied');
    assert.equal((await allowed(two, clock, 'req-1')).policyVersion.split('@')[0], 'v1');

    const [bob, carol] = [await signIn('staff-bob'), await signIn('staff-carol', two)];
    const results = await Promise.allSettled([one.policy.approvals.decide(shop, change.id, { checker: bob, approve: true }), two.policy.approvals.decide(shop, change.id, { checker: carol, approve: false })]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
    const settled = await one.policy.approvals.get(shop, change.id);
    assert.ok(settled?.status === 'approved' || settled?.status === 'rejected');
    assert.deepEqual((await two.trust.ledger.verify(shop)).findings, []);
  });

  test(`${name}: a person cannot approve a change made with a key they issued, with a key issued by that key, or by an agent acting for them`, async (t) => {
    const { nodes: [one, two], clock, signIn } = await world(t, open);
    const shop = tenantScope(SHOP);
    await one.identity.roles.assign(shop, { subject: { kind: 'staff', id: 'staff-alice' }, roles: ['tenant_admin'], by: ADMIN });
    const [alice, bob] = [await signIn('staff-alice'), await signIn('staff-bob', two)];
    await one.policy.ruleSets.store(shop, rules('v1'), alice);
    await one.policy.ruleSets.bootstrap(shop, 'v1', bob);
    // Alice issues a key that may propose rule sets and a key that may issue keys; the second makes a third.
    const keyOf = async (by: Principal, roles: readonly string[], on: Node = two): Promise<Principal> => on.identity.authenticate(shop, { kind: 'api_key', key: (await one.identity.apiKeys.issue(shop, { name: 'pipeline', roles, by })).key });
    const direct = await keyOf(alice, ['risk']);
    const chained = await keyOf(await keyOf(alice, ['tenant_admin']), ['risk']);
    await one.identity.agents.register(shop, { id: 'helper', displayName: 'Helper', scopes: [], by: alice });
    const agent = await two.identity.agents.principalOf(shop, 'helper', alice);
    assert.deepEqual([direct.responsible, chained.responsible, agent.responsible].map((who) => who?.id), ['staff-alice', 'staff-alice', 'staff-alice']);

    await two.policy.ruleSets.store(shop, { ...rules('v2'), rules: [{ id: 'everything', when: { field: 'action.access', op: 'in', value: ['read', 'write'] }, effect: 'allow' }] }, direct);
    for (const maker of [direct, chained]) {
      const change = await two.policy.ruleSets.requestActivation(shop, { version: 'v2', reason: 'made with a key of Alice', maker });
      await assert.rejects(one.policy.approvals.decide(shop, change.id, { checker: alice, approve: true }), { code: 'forbidden', details: { reason: 'self_approval' } });
      await assert.rejects(one.policy.approvals.decide(shop, change.id, { checker: await keyOf(alice, ['risk'], one), approve: true }), { code: 'forbidden' }, 'nor with another key of hers: only a person decides');
      await one.policy.approvals.decide(shop, change.id, { checker: bob, approve: false });
    }
    // The other direction: what Alice asks for herself is decided neither by her key nor by an agent acting for her.
    const own = await one.policy.ruleSets.requestActivation(shop, { version: 'v2', reason: 'asked by Alice', maker: alice });
    for (const checker of [direct, agent]) await assert.rejects(two.policy.approvals.decide(shop, own.id, { checker, approve: true }), { code: 'forbidden' });
    assert.equal((await allowed(two, clock, 'req-1')).policyVersion.split('@')[0], 'v1', 'the rule set that allows everything never became active');
    const exported = (await exportOf(one.trust)).join('\n');
    assert.ok(exported.includes('"self_approval"') && exported.includes(`"onBehalfOf":{"id":"staff-alice","kind":"staff"}`), 'the ledger names the person behind the key');
    assert.deepEqual((await one.trust.ledger.verify(shop)).findings, []);
  });

  test(`${name}: someone who manages identity and roles cannot make themselves an administrator, through the issuer or through a service`, async (t) => {
    const { nodes: [one, two], signIn } = await world(t, open);
    const shop = tenantScope(SHOP);
    await one.identity.roles.assign(shop, { subject: { kind: 'staff', id: 'staff-sam' }, roles: ['security'], by: ADMIN });
    const sam = await signIn('staff-sam');
    assert.deepEqual(sam.roles, ['security']);
    await one.policy.ruleSets.store(shop, rules('v1'), await signIn('staff-alice'));
    await one.policy.ruleSets.bootstrap(shop, 'v1', await signIn('staff-bob'));
    await one.policy.ruleSets.store(shop, rules('v2'), await signIn('staff-alice'));
    const change = await one.policy.ruleSets.requestActivation(shop, { version: 'v2', reason: 'new rules', maker: await signIn('staff-alice') });

    // Through the issuer: a role map for a group of their own, or keys of their own.
    const [current] = await one.identity.issuers.list(shop);
    assert.ok(current);
    const own = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'sam-1' });
    const x = Buffer.from(cryptoRegistry.exportPublicKey(own.publicKey).spki, 'base64url').subarray(12).toString('base64url');
    await assert.rejects(one.identity.issuers.put(shop, { ...current, roleClaim: 'groups', roleMap: { everyone: 'tenant_admin' } }, sam), { code: 'forbidden' });
    await assert.rejects(two.identity.issuers.put(shop, { ...current, jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid: 'sam-1' }] } }, sam), { code: 'forbidden' });
    assert.deepEqual(await two.identity.issuers.list(shop), [current]);

    // Through a service they set up: it gets no more than they hold, and cannot give roles itself.
    const robot = { kind: 'service', id: 'robot-1' } as const;
    await assert.rejects(one.identity.roles.assign(shop, { subject: robot, roles: ['tenant_admin'], by: sam }), { code: 'forbidden', details: { reason: 'grant_exceeds_own' } });
    await one.identity.roles.assign(shop, { subject: robot, roles: ['security'], by: sam });
    const asRobot: Principal = { kind: 'service', id: 'robot-1', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: ['security'], scopes: [], authenticatedAt: iso(START) };
    await assert.rejects(two.identity.roles.assign(shop, { subject: { kind: 'staff', id: 'staff-sam' }, roles: ['tenant_admin'], by: asRobot }), { code: 'forbidden', details: { reason: 'no_person' } });

    const again = await signIn('staff-sam', two);
    assert.deepEqual(again.roles, ['security'], 'nothing was gained');
    await assert.rejects(two.identity.authorize(shop, again, 'policy.approve'), { code: 'forbidden' });
    await assert.rejects(two.policy.approvals.decide(shop, change.id, { checker: again, approve: true }), { code: 'forbidden' });
    assert.equal((await one.policy.approvals.get(shop, change.id))?.status, 'pending');
    assert.deepEqual((await one.trust.ledger.verify(shop)).findings, []);
  });

  test(`${name}: an API key issued on one node opens the same tenant on the other, and the store never holds it`, async (t) => {
    const { nodes: [one, two], stores, clock } = await world(t, open);
    const shop = tenantScope(SHOP);
    const issued = await one.identity.apiKeys.issue(shop, { name: 'website', roles: ['service'], scopes: ['action:orders.*'], by: ADMIN });
    const credential = { kind: 'api_key', key: issued.key } as const;
    assert.equal(await two.identity.resolveTenant({ credential }), SHOP);
    const service = await two.identity.authenticate(shop, credential);
    await two.identity.authorize(shop, service, 'action:orders.refund');
    await assert.rejects(two.identity.authorize(shop, service, 'keys.manage'), { code: 'forbidden' });
    const secret = issued.key.reveal().split('.')[3] as string;
    const everything = JSON.stringify((await stores[1].storage.kv.list(shop, 'identity.api-keys')).items) + (await exportOf(two.trust)).join('\n');
    assert.ok(!everything.includes(secret) && everything.includes(issued.info.id));

    await one.identity.hosts.bind(shop, 'chat.demo-shop.example', operator(SHOP));
    assert.equal(await two.identity.resolveTenant({ credential: { kind: 'none' }, host: 'Chat.Demo-Shop.example:443' }), SHOP);
    await assert.rejects(two.identity.hosts.bind(tenantScope('demo-hotel'), 'chat.demo-shop.example', operator('demo-hotel')), { code: 'conflict' });
    const renamed = new SecretValue(issued.key.reveal().replace(SHOP, 'demo-hotel'));
    await assert.rejects(two.identity.resolveTenant({ credential: { kind: 'api_key', key: renamed }, host: 'chat.demo-shop.example' }), { code: 'unauthenticated' }, 'a key that is not valid does not fall through to the host');

    await one.identity.apiKeys.revoke(shop, issued.info.id, ADMIN);
    await assert.rejects(two.identity.resolveTenant({ credential, host: 'chat.demo-shop.example' }), { code: 'unauthenticated' }, 'a revoked key does not fall through to the host');
    await stores[0].platform.tenants.put(platformScope(), { ...tenant(SHOP, 'suspended'), updatedAt: iso(clock.now()) });
    await assert.rejects(two.identity.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-shop.example' }), { code: 'tenant_missing' });
    assert.deepEqual((await one.trust.ledger.verify(shop)).findings, []);
  });

  test(`${name}: a velocity limit holds across two nodes deciding at once`, async (t) => {
    const { nodes: [one, two], clock, signIn } = await world(t, open);
    const shop = tenantScope(SHOP);
    await one.policy.ruleSets.store(shop, rules('v1', [{ id: 'rate', kind: 'velocity', actions: ['orders.*'], per: 'customer', windowSeconds: 3600, maxCount: 5 }]), await signIn('staff-alice'));
    await one.policy.ruleSets.bootstrap(shop, 'v1', await signIn('staff-bob'));
    const decisions = await Promise.all(Array.from({ length: 12 }, (_, n) => (n % 2 === 0 ? one : two).policy.engine.decide(shop, request(clock, `req-${n}`))));
    assert.equal(decisions.filter((decision) => decision.effect === 'allow').length, 5);
    assert.ok(decisions.every((decision) => decision.effect === 'allow' || decision.reasons.some((reason) => reason.code === 'limit_velocity_exceeded')));
  });
}
