/** The wizard at tenants whose packs already answer a great deal: what the packs answer stays theirs, in Arabic as well, and a tenant with several packs starts from the rules of all of them. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tenantIdOf, tenantScope, withTenant, platformScope, type ActionOutcome, type JsonObject } from '@ameen/kernel';
import { connectSystem, contentOf, journeys, prepareSystem, talkAsCustomer } from '../lib/connect-journey.mjs';
import { PLATFORM } from './admin-helpers.js';
import { NEW, connectWorld, type ConnectWorld } from './connect-world.js';
import { ROOT } from './server-helpers.js';

const setPacks = async (world: ConnectWorld, packIds: readonly string[], more: JsonObject = {}): Promise<void> => {
  const owner = world.person('demo-owner', PLATFORM);
  const { tenant: { id: _id, createdAt: _made, updatedAt: _changed, ...record }, version } = await owner(`/platform/tenants/${NEW}`);
  await owner(`/platform/tenants/${NEW}`, { tenant: { ...record, ...more, packIds: [...packIds] }, version }, 'PUT');
};
const sayingOf = (draft: any, phrases: readonly string[]): JsonObject => {
  const content = structuredClone(contentOf(draft)) as any;
  content.choices.listDeliveries.phrases = phrases;
  return content;
};

test('no Arabic word of everyday takes a request from a pack, and a whole wish that does is named', async (t) => {
  const world = await connectWorld(t);
  await setPacks(world, ['bank']);
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const { at, draft, version: first } = await prepareSystem(admin, journeys(world.systems).openapi, 'bank');
  let version = first;
  const say = async (...phrases: string[]): Promise<any> => {
    const kept = await admin(at, { version, content: sayingOf(draft, phrases) }, 'PUT');
    ({ version } = kept);
    return kept;
  };
  for (const phrase of ['حسابي', 'بطاقتي', 'طلبي', 'ممكن', 'أبغى', 'عندي', 'أبي', 'عايز', 'لو سمحت', 'ممكن حسابي', 'أبغى بطاقتي', 'الحساب', 'بطاقـتي']) {
    assert.ok((await say(phrase)).problems.some(({ code }: any) => code === 'phrase_common'), phrase);
  }
  // Words a rule of the pack answers never reach another action, whoever writes them.
  assert.deepEqual((await say('كم رصيد حسابي')).problems, [{ code: 'phrase_answered', operation: 'listDeliveries', field: 'كم رصيد حسابي (accounts.get_balance)' }]);
  const wish = await say('أوقف بطاقتي', 'شحناتي');
  assert.deepEqual(wish.problems, []);
  assert.ok(wish.summary.moves.length > 0 && wish.summary.moves.some(({ text, to }: any) => text.includes('بطاقتي') && to === 'custom.list_deliveries'), JSON.stringify(wish.summary.moves));

  // The pack knows what this is about and would ask which: a stolen card is no delivery, so that is named too.
  const open = await say('بطاقة الصراف');
  assert.ok(open.summary.moves.some(({ text, from, to }: any) => text === 'بطاقة الصراف' && /^cards/.test(from) && to === 'custom.list_deliveries'), JSON.stringify(open.summary.moves));

  // In force, the pack still answers whatever one of its rules knows, also when the tenant's words are in it.
  const own = await say('شحناتي');
  assert.deepEqual([own.problems, own.summary.moves], [[], []]);
  const { change } = await admin(`${at}/changes`, { version, reason: 'connect' });
  await second(`/changes/${change.id}/decision`, { approve: true });
  await admin(`/changes/${change.id}/apply`, {});
  const placed = async (texts: readonly string[]): Promise<(string | undefined)[]> => {
    const { store, registry } = world.server.modules;
    const tenant = (await store.platform.tenants.get(platformScope(), tenantIdOf(tenantScope(NEW))))?.tenant ?? assert.fail('no tenant');
    const { placesOf } = await import('@ameen/agent-runtime');
    return (await withTenant(tenant, () => placesOf(registry, tenantScope(NEW), texts))).map(({ action }) => action);
  };
  assert.deepEqual(await placed(['وين شحناتي', 'كم رصيد حسابي', 'كم رصيدي بعد شحناتي']), ['custom.list_deliveries', 'accounts.get_balance', 'accounts.get_balance']);
});

test('every pack is measured in Arabic as well, by requests of its own and with what it reaches today', () => {
  for (const pack of ['generic', 'hospitality', 'bank']) {
    const { evals } = JSON.parse(readFileSync(join(ROOT, 'packs', pack, 'pack.json'), 'utf8'));
    const cases = readFileSync(join(ROOT, 'packs', pack, 'evals', 'routing-arabic.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(cases.length >= 20 && cases.every(({ query }) => /[\u0600-\u06ff]/.test(query)), pack);
    const set = evals.find(({ id }: any) => id === 'routing-arabic');
    assert.ok(set?.kind === 'routing' && set.baseline !== undefined && evals.some(({ id, kind }: any) => kind === 'routing' && id !== 'routing-arabic'), `${pack}: a set of its own beside the other`);
  }
});

test('a tenant with two packs goes the whole way, and the rules of both still hold for their own actions', async (t) => {
  const world = await connectWorld(t);
  await setPacks(world, ['generic', 'bank'], { mode: 'demo' });
  const [admin, second, risk] = [world.person('demo-admin'), world.person('demo-admin-2'), world.person('demo-risk')];
  const journey = journeys(world.systems).openapi;
  await assert.rejects(prepareSystem(admin, journey, 'generic'), /rules_of_several_packs/);

  // The way out: what is offered is stored as it is and put into force.
  const { from, start } = await risk('/policy-start');
  assert.equal(from, 'packs');
  assert.equal((await risk('/policies')).active, null, 'looking changes nothing');
  await risk('/policies', { content: start });
  await risk(`/policies/${start.version}/first`, {});
  const { shown } = await connectSystem({ admin, second }, journey, 'generic');
  const [summary] = shown.content.parts;
  assert.deepEqual([summary.wanted.rules.firstOfTenant, summary.wanted.rules.changes], [false, [{ rule: 'own-list-deliveries', action: 'custom.list_deliveries', from: null, to: 'allow' }, { rule: 'own-move-delivery', action: 'custom.move_delivery', from: null, to: 'confirm' }]]);
  assert.equal((await risk('/policy-start')).from, 'rules_in_force');
  await talkAsCustomer(world.customer('cust-1'), journey, 'two-packs');
  assert.equal(world.arrivals().length, 1);

  const { store, gateway } = world.server.modules;
  const scope = tenantScope(NEW);
  const tenant = (await store.platform.tenants.get(platformScope(), tenantIdOf(scope)))?.tenant ?? assert.fail('no tenant');
  let count = 0;
  const request = async (actionId: string, args: JsonObject, authLevel: 'authenticated' | 'step_up' = 'authenticated'): Promise<ActionOutcome> => withTenant(tenant, () => gateway.request(scope, {
    actionId, args, customer: { id: 'cust-7', authLevel }, actor: { kind: 'agent', id: 'agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } }, channel: { kind: 'web' }, strategyLevel: 'L3',
    sessionId: `s-${(count += 1)}`, turnId: 'turn-1', idempotencyKey: `key-${count}`,
  }));
  const seen: Record<string, string> = {};
  for (const [name, level] of [['generic', 'authenticated'], ['bank', 'authenticated'], ['generic', 'step_up'], ['bank', 'step_up']] as const) {
    for (const [action, args] of CASES[name] ?? []) {
      const outcome = await request(action, args, level);
      seen[`${action} ${level}`] = outcome.status === 'failed' ? outcome.error.code : outcome.status;
    }
  }
  assert.deepEqual(seen, {
    // What may run runs: this customer has no orders. A change waits for a yes, some for a stronger sign-in first, and what a pack forbids stays forbidden.
    'orders.list_orders authenticated': 'not_found', 'orders.list_orders step_up': 'not_found', 'accounts.get_balance authenticated': 'executed', 'accounts.get_balance step_up': 'executed',
    'orders.cancel_order authenticated': 'confirmation_required', 'orders.cancel_order step_up': 'confirmation_required', 'cards.freeze_card authenticated': 'confirmation_required', 'cards.freeze_card step_up': 'confirmation_required',
    'account.close_account authenticated': 'step_up_required', 'account.close_account step_up': 'confirmation_required', 'payments.domestic_transfer authenticated': 'step_up_required', 'payments.domestic_transfer step_up': 'confirmation_required',
    'servicing.next_best_action authenticated': 'denied', 'servicing.next_best_action step_up': 'denied',
  });
});
const CASES: Record<string, [string, JsonObject][]> = {
  generic: [['orders.list_orders', {}], ['account.close_account', {}], ['orders.cancel_order', { order: 'DS-90001' }]],
  bank: [['accounts.get_balance', { account: 'current' }], ['cards.freeze_card', { card: '1234' }], ['payments.domestic_transfer', { beneficiary: 'Sara', amount: 100, sourceAccount: 'current' }], ['servicing.next_best_action', { signals: 'x' }]],
};

test('a request asked for when the tenant had other packs is not carried out', async (t) => {
  const world = await connectWorld(t);
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const { at, version } = await prepareSystem(admin, journeys(world.systems).openapi, 'generic');
  const { change } = await admin(`${at}/changes`, { version, reason: 'connect' });
  await second(`/changes/${change.id}/decision`, { approve: true });
  await setPacks(world, ['generic', 'bank']);
  await assert.rejects(admin(`/changes/${change.id}/apply`, {}), /: 409 /);
  assert.deepEqual([(await admin('/connectors')).items, (await admin('/policies')).active], [[], null], 'nothing of it is in force');
  assert.deepEqual((await admin(at)).problems.map(({ code }: any) => code), ['rules_of_several_packs'], 'and the draft says what to do first');
});
