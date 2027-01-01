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
import { test } from 'node:test';
import { SecretValue, createManualClock, cryptoRegistry, tenantScope, withTenant, type ActionDef, type JsonObject, type JsonValue, type ModelToolDef, type SlotDef } from '@ameen/kernel';
import { callWords } from '@ameen/channels';
import { createModelGateway, loadGatewayConfig } from '@ameen/model-gateway';
import { createPackLoader, type LoadedPack } from '@ameen/packs';
import { checkRuleSet } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { PACKS, START, TENANTS, keys, loader, staff, tenantOf, world, type PackId } from './packs-world.js';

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

test('in every pack the words of the key for a person lead to a person by a rule, in both languages, and the bank marks what cannot wait', async () => {
  for (const { id, content } of await loader.loadAll(PACKS)) {
    const fits = (text: string) => content.routing.filter(({ all, none = [] }) => all.every((one) => new RegExp(one, 'iu').test(text)) && !none.some((one) => new RegExp(one, 'iu').test(text)));
    const forPeople = new Set(content.actions.filter(({ handsOver }) => handsOver !== undefined).map((action) => action.id));
    for (const locale of ['en', 'ar']) assert.ok(fits(callWords('askPerson', locale)).some(({ action }) => action !== undefined && forPeople.has(action)), `${id} ${locale}`);
    if (id !== 'bank') continue;
    for (const text of ['my card was stolen', 'I lost my card', 'freeze my card', 'there is an unauthorised payment', 'سرقت بطاقتي', 'ضاعت بطاقتي']) assert.ok(fits(text).some(({ urgent }) => urgent), text);
    for (const text of ['what is my balance', 'which card suits me', 'ما هو رصيدي']) assert.ok(!fits(text).some(({ urgent }) => urgent), text);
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

test('a tenant can hide what the template of its pack does not speak of', async (t) => {
  const w = await world(t, ['bank']);
  const bank = tenantScope('demo-bank');
  const added = [['servicing.get_profile', '/address'], ['payments.list_billers', '/billers/*/customerNumber']] as const;
  const change = Object.fromEntries(added.map(([id, path]) => [id, { addMasks: [{ path, strategy: 'redact' }] }]));
  const { payload } = await w.as('demo-bank', () => w.overlays.propose(bank, { format: 1, pack: 'bank', packVersion: '1.0.0', actions: { change } }, staff('alice', 'demo-bank', ['engineer', 'risk'])));
  await w.approve('demo-bank', 'pack.overlay.activate', payload);
  for (const [id, path] of added) {
    const action = await w.as('demo-bank', () => w.packs.action(bank, id));
    assert.ok(action?.resultMasking.some((mask) => mask.path === path && mask.strategy === 'redact'), id);
  }
});
