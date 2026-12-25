/**
 * The packs of this repository on the real store, ledger, identity, policy and gateways: what a
 * deployment composes. The pack package knows none of those, so this is where its shapes meet
 * theirs. Held here: every pack loads and is refused once changed, every action of every pack runs
 * for its demo tenant with nothing masked left open, the rules are ones the policy module takes,
 * and an overlay takes effect only when a second person approved it, for its own tenant only.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  SecretValue, createManualClock, cryptoRegistry, currentTenant, platformScope, tenantScope, withTenant,
  type ActionDef, type ActionOutcome, type JsonObject, type JsonValue, type ModelToolDef, type Principal, type SlotDef, type Tenant, type TenantId,
} from '@ameen/kernel';
import { createActionGateway } from '@ameen/action-gateway';
import { createIdentity } from '@ameen/identity';
import { createModelGateway, loadGatewayConfig } from '@ameen/model-gateway';
import { DEVELOPMENT_KEYS, createOverlays, createPackLoader, createPackRegistry, type LoadedPack } from '@ameen/packs';
import { checkRuleSet, createPolicy, type RuleSet } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust } from '@ameen/trust';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { repoRoot } from './helpers.js';

const PACKS = join(repoRoot, 'packs');
const TENANTS = { bank: 'demo-bank', generic: 'demo-shop', hospitality: 'demo-hotel' } as const;
type PackId = keyof typeof TENANTS;
const keys = DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
const loader = createPackLoader({ trust: { keys, developmentKeys: 'accept' }, hooks: PACK_HOOKS });
const START = Date.parse('2026-12-24T08:00:00.000Z');
const at = new Date(START).toISOString();

test('the three packs load and validate, each for its demo tenant', async () => {
  const loaded = await loader.loadAll(PACKS);
  assert.deepEqual(loaded.map(({ id }) => id), ['bank', 'generic', 'hospitality']);
  for (const { id, content, signature } of loaded) {
    assert.deepEqual(content.manifest.demoTenants, [TENANTS[id as PackId]]);
    assert.ok(content.actions.length >= 18 && content.agents.length >= 4 && content.evals.length > 0 && content.workflows.length > 0, id);
    assert.deepEqual(content.manifest.locales, ['en', 'ar']);
    assert.ok(signature.algorithms.includes('ed25519'));
  }
});

test('the packs of the repository do not load where the development key is not accepted', () => {
  assert.throws(() => createPackLoader({ trust: { keys }, hooks: PACK_HOOKS }), { code: 'signature_invalid' });
  const other = cryptoRegistry.exportPublicKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'release' }).publicKey);
  return assert.rejects(createPackLoader({ trust: { keys: [other] }, hooks: PACK_HOOKS }).load(join(PACKS, 'generic')), { code: 'signature_invalid' });
});

test('a pack that was modified fails its signature: a prompt, a limit, a hook, an evaluation set', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ameen-packs-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const [index, [path, from, to]] of ([['rules.json', '"50000"', '"500000"'], ['actions/payments.json', '"always"', '"policy"'], ['hooks/finance.ts', '/ 12', '/ 13'], ['evals/slot-fill.jsonl', '500', '501'], ['data/zakat.json', '0.025', '0.02']] as const).entries()) {
    const copy = join(root, String(index), 'bank');
    cpSync(join(PACKS, 'bank'), copy, { recursive: true });
    const text = readFileSync(join(copy, path), 'utf8');
    assert.ok(text.includes(from), path);
    writeFileSync(join(copy, path), text.replace(from, to));
    await assert.rejects(loader.load(copy), (error: Error & { code?: string }) => error.code === 'signature_invalid' && error.message.includes(`${path} was changed`), path);
  }
});

const staff = (id: string, tenant: string, roles: readonly string[]): Principal => ({ kind: 'staff', id, tenantId: tenant as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: at });
const tenantOf = (id: string, pack: string, mode: 'demo' | 'live'): Tenant => ({ id: id as TenantId, displayName: id, mode, status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [pack], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at });

/** Everything between a request and its answer, for the demo tenants of two packs. */
async function world(t: TestContext, packIds: readonly PackId[], mode: 'demo' | 'live' = 'demo') {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger' }).privateKey));
  const trust = createTrust({ storage: store.storage, signer, clock, checkpointEvery: 100 });
  const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
  const policy = createPolicy({ storage: store.storage, ledger: trust.ledger, identity, clock });
  const loaded = await loader.loadAll(PACKS, packIds);
  const overlays = createOverlays({ storage: store.storage, ledger: trust.ledger, identity, packs: loaded, clock, crypto: cryptoRegistry });
  policy.approvals.register(overlays.changeKind);
  const tenants = new Map(packIds.map((id) => [TENANTS[id] as string, tenantOf(TENANTS[id], id, mode)]));
  const packs = createPackRegistry({ packs: loaded, installed: async () => currentTenant().packIds, overlays });
  const gateway = createActionGateway({ storage: store.storage, ledger: trust.ledger, policy: policy.engine, packs, identity, clock, hooks: packs.hooks, fixtures: packs.fixtures, secrets: { resolve: async () => new SecretValue('unused') } });
  for (const [id, tenant] of tenants) {
    const scope = tenantScope(id);
    await store.platform.tenants.put(platformScope(), tenant);
    for (const [person, roles] of [['alice', ['engineer', 'risk']], ['bob', ['engineer', 'risk', 'tenant_admin']]] as const) await identity.roles.assign(scope, { subject: { kind: 'staff', id: person }, roles, by: staff('admin', id, ['tenant_admin']) });
    const rules = loaded.find((pack) => pack.id === tenant.packIds[0])?.content.rules as unknown as RuleSet;
    await policy.ruleSets.store(scope, rules, staff('alice', id, ['engineer', 'risk']));
    await policy.ruleSets.bootstrap(scope, rules.version, staff('bob', id, ['risk']));
  }
  t.after(() => store.platform.close(platformScope()));
  let n = 0;
  const as = <T>(tenant: string, fn: () => Promise<T>): Promise<T> => withTenant(tenants.get(tenant) as Tenant, fn);
  const customer = { id: 'cust-7', authLevel: 'step_up' } as const;
  const base = { customer, actor: { kind: 'agent', id: 'agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } } as const, channel: { kind: 'web' } as const, strategyLevel: 'L3' as const };
  return {
    loaded, packs, policy, overlays, as,
    request: (tenant: string, actionId: string, args: JsonObject, sessionId = `s-${(n += 1)}`): Promise<ActionOutcome> => as(tenant, () => gateway.request(tenantScope(tenant), { ...base, actionId, args, sessionId, turnId: 'turn-1', idempotencyKey: `key-${(n += 1)}` })),
    confirm: (tenant: string, token: string, sessionId: string): Promise<ActionOutcome> => as(tenant, () => gateway.confirm(tenantScope(tenant), { token, accepted: true, actor: { kind: 'customer', id: 'cust-7' }, customer, sessionId, turnId: 'turn-2' })),
  };
}

/** A value the slot takes. */
function sample(slot: SlotDef): JsonValue {
  if (slot.values) return slot.values[0] as string;
  if (slot.type === 'date') return '2027-01-15';
  if (slot.type === 'datetime') return '2027-01-15T09:00:00Z';
  if (slot.type === 'boolean') return true;
  if (slot.type !== 'string') return Math.max(slot.minimum ?? 1, 2);
  return slot.pattern?.includes('[A-Z]{2}') ? 'XD00000000000000009009' : 'ds-1001';
}
const argsOf = (action: ActionDef): JsonObject => Object.fromEntries(action.slots.filter((slot) => slot.required && !slot.bind).map((slot) => [slot.name, sample(slot)]));

/** Every whole number of a card, an account or an IBAN and every contact detail in the demonstration data that must not leave in full. */
function secretsOf(pack: LoadedPack): Set<string> {
  const names = new Set(pack.content.manifest.maskedFields);
  const found = new Set<string>();
  JSON.stringify(pack.content.fixtures, (name, value: unknown) => {
    if (names.has(name) && typeof value === 'string' && value.length > 8) found.add(value);
    return value;
  });
  return found;
}

for (const id of Object.keys(TENANTS) as PackId[]) {
  test(`${id}: every action runs for the demo tenant by the pack's own rules, asks where it must, and masks what it must`, async (t) => {
    const w = await world(t, [id]);
    const tenant = TENANTS[id];
    const [pack] = w.loaded;
    assert.ok(pack);
    const secret = secretsOf(pack);
    assert.ok(secret.size > 0);
    for (const action of await w.as(tenant, () => w.packs.actions(tenantScope(tenant)))) {
      if (action.id === 'servicing.next_best_action') continue;
      let outcome = await w.request(tenant, action.id, argsOf(action), 'session');
      if (action.confirmation === 'always') {
        assert.equal(outcome.status, 'confirmation_required', `${action.id} ${JSON.stringify(outcome)}`);
        if (outcome.status === 'confirmation_required') outcome = await w.confirm(tenant, outcome.confirmation.token, 'session');
      }
      assert.ok(outcome.status === 'executed', `${action.id} ${JSON.stringify(outcome)}`);
      const text = JSON.stringify(outcome.result);
      for (const value of secret) assert.equal(text.includes(value), false, `${action.id} gives ${value}`);
    }
  });

  test(`${id}: the policy module takes the rules as they are`, async () => {
    const pack = await loader.load(join(PACKS, id));
    assert.deepEqual(checkRuleSet(pack.content.rules), []);
  });
}

test('the bank: whose data it is comes from the gateway, amounts have a ceiling, and suggestions are off', async (t) => {
  const w = await world(t, ['bank']);
  const failed = async (actionId: string, args: JsonObject): Promise<unknown> => {
    const outcome = await w.request('demo-bank', actionId, args);
    return outcome.status === 'failed' || outcome.status === 'denied' ? outcome.status : outcome;
  };
  assert.equal(await failed('accounts.get_balance', { account: 'all', customerId: 'cust-8' }), 'failed');
  const transfer = { beneficiary: 'Omar Sample', sourceAccount: 'Everyday Current' };
  assert.equal(await failed('payments.domestic_transfer', { ...transfer, amount: '50000.01' }), 'denied');
  assert.equal((await w.request('demo-bank', 'payments.domestic_transfer', { ...transfer, amount: '50000' })).status, 'confirmation_required');
  assert.equal(await failed('servicing.next_best_action', { signals: 'none' }), 'denied');
  for (const { content } of w.loaded) for (const action of content.actions) if (action.dataClassification !== 'public') assert.ok(action.slots.some(({ bind }) => bind === 'customer.id'), action.id);
});

test('a live tenant gets no demonstration data', async (t) => {
  const w = await world(t, ['generic'], 'live');
  const outcome = await w.request('demo-shop', 'orders.track_order', {});
  assert.equal(outcome.status, 'failed', JSON.stringify(outcome));
});

test('an overlay takes effect when a second person approved it, and for its own tenant only', async (t) => {
  const w = await world(t, ['generic', 'hospitality']);
  const shop = tenantScope('demo-shop');
  const [alice, bob] = [staff('alice', 'demo-shop', ['engineer', 'risk']), staff('bob', 'demo-shop', ['engineer', 'risk', 'tenant_admin'])];
  assert.equal((await w.request('demo-shop', 'orders.track_order', {})).status, 'executed');
  const overlay = { format: 1, pack: 'generic', packVersion: '1.0.0', actions: { change: { 'orders.track_order': { confirmation: 'always' } }, disable: ['orders.reschedule_booking'] } };
  const { payload } = await w.as('demo-shop', () => w.overlays.propose(shop, overlay, alice));
  const change = await w.as('demo-shop', () => w.policy.approvals.submit(shop, { kind: 'pack.overlay.activate', payload, reason: 'be careful', maker: alice }));
  await assert.rejects(w.as('demo-shop', () => w.policy.approvals.decide(shop, change.id, { checker: alice, approve: true })));
  await assert.rejects(w.as('demo-shop', () => w.policy.approvals.apply(shop, change.id, { by: alice })));
  assert.equal((await w.request('demo-shop', 'orders.track_order', {})).status, 'executed', 'not before it is approved');
  await w.as('demo-shop', () => w.policy.approvals.decide(shop, change.id, { checker: bob, approve: true }));
  await w.as('demo-shop', () => w.policy.approvals.apply(shop, change.id, { by: alice }));
  assert.equal((await w.request('demo-shop', 'orders.track_order', {})).status, 'confirmation_required');
  assert.notEqual((await w.request('demo-shop', 'orders.reschedule_booking', { booking: 'BK-311', newDate: '2027-01-15' })).status, 'executed');
  assert.equal((await w.request('demo-hotel', 'reservations.list_my_stays', {})).status, 'executed');
});

test('what the packs declare personal does not reach a model, and names of products do', async () => {
  const store = new MemoryStore({ clock: createManualClock(START) });
  const wire: string[] = [];
  const gateway = createModelGateway({
    config: loadGatewayConfig({ providers: { near: { kind: 'openai-compatible', endpoint: 'https://near.example/v1', region: 'local', credentialRef: 'env:KEY' } }, routes: [{ id: 'r', provider: 'near', model: 'm', tier: 'large', price: { input: '0', output: '0' } }], tasks: { compose: ['large'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited' } }),
    storage: store.storage, ledger: { append: async () => ({}), appendPlatform: async () => ({}) } as never, identity: { authorize: async () => undefined } as never,
    secrets: { resolve: async () => new SecretValue('k') },
    fetcher: async (_url, init) => {
      wire.push(init.body ?? '');
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    },
  });
  const send = async (packId: PackId, actionId: string, content?: JsonValue): Promise<string> => {
    const { content: pack } = await loader.load(join(PACKS, packId));
    const action = pack.actions.find(({ id }) => id === actionId);
    assert.ok(action);
    const tool: ModelToolDef = { name: actionId, description: action.description, parameters: { type: 'object' }, personalFields: action.personalFields ?? [], plainFields: action.plainFields ?? [] };
    const tenant = tenantOf(TENANTS[packId], packId, 'demo');
    await withTenant(tenant, () => gateway.model.generate(tenantScope(tenant.id), { task: 'compose', tools: [tool], messages: [{ role: 'user', content: 'Show me' }, { role: 'assistant', content: '', toolCalls: [{ id: 'c', name: actionId, arguments: {} }] }, { role: 'tool', toolCallId: 'c', name: actionId, content: content ?? (pack.fixtures[actionId]?.default as JsonValue) }] }));
    return wire.at(-1) ?? '';
  };
  assert.doesNotMatch(await send('bank', 'payments.list_beneficiaries'), /Omar|Layla|Noor|XD0/);
  assert.doesNotMatch(await send('bank', 'accounts.get_iban', { iban: 'not in the form of one' }), /not in the form/);
  assert.doesNotMatch(await send('generic', 'account.get_profile'), /Noor|noor\.sample/);
  assert.match(await send('bank', 'cards.recommend_cards'), /Demo Journey/);
  assert.match(await send('hospitality', 'reservations.list_room_types'), /Family suite/);
  assert.match(await send('hospitality', 'dining.get_menu'), /Lentil soup/);
});
