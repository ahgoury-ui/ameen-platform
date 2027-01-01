/** Plans, usage and invoices over the admin API: who decides, what a tenant sees, and what is left when it is gone. Decision 0127. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { PLATFORM, watched } from './admin-helpers.js';
import { QUIET } from './admin-tenant.js';
import { PLAN, SHOP, addPlan, early, givePlan, monthOf, onPlatform, planWith, toNextMonth, tokenOf, passes } from './usage-kit.js';
import { inTenant, turnOn } from './voice-kit.js';

const [OWNER, OTHER] = ['demo-owner', 'demo-owner-2'];
const HOTEL = 'demo-hotel';
const DAY = 86_400_000;

test('a version of a plan is for good, a tenant keeps the one it was given, and both take two people', async (t) => {
  const world = await early(t);
  const { ok, ask, decide } = world;
  const month = monthOf(world.now());
  const propose = async (path: string, body: JsonObject): Promise<any> => (await ok(PLATFORM, OWNER, path, { body: { reason: 'for the test', ...body } })).change;
  const wrong = await ask(PLATFORM, OWNER, '/platform/plans', { body: { plan: planWith('harbour', { features: ['erasure'] }), reason: 'for the test' } });
  assert.deepEqual([wrong.status, /features are of voice, whatsapp/.test(wrong.text)], [400, true], wrong.text);
  // Two ask for the same next version: the second is told that it was changed.
  const [one, two] = [await propose('/platform/plans', { plan: PLAN }), await propose('/platform/plans', { plan: planWith('harbour', { fee: '7' }) })];
  assert.equal((await ask(PLATFORM, OWNER, `/platform/changes/${one.id}/decision`, { body: { approve: true } })).status, 403, 'not alone');
  await decide(PLATFORM, OWNER, OTHER, one.id);
  assert.equal((await ask(PLATFORM, OTHER, `/platform/changes/${two.id}/decision`, { body: { approve: true } })).status, 409);
  assert.deepEqual((await ok(PLATFORM, 'demo-operator', '/platform/plans')).items, [{ ...PLAN, version: 1 }]);

  const give = async (body: JsonObject, tenant = SHOP): Promise<{ status: number; text: string }> => ask(PLATFORM, OWNER, `/platform/tenants/${tenant}/plan`, { body: { reason: 'agreed', ...body } });
  assert.equal((await give({ plan: 'harbour', version: 3, from: month })).status, 404);
  assert.equal((await give({ plan: 'harbour', from: month })).status, 400, 'a plan without its version');
  assert.equal((await give({ plan: 'harbour', version: 1, from: '2027-13' })).status, 400);
  for (const account of ['4111 1111 1111 1111', '4111111111111111', '1234-5678-9012-3456']) assert.match((await give({ plan: 'harbour', version: 1, from: month, account })).text, /looks like the number of a card/, account);
  const about = `/platform/tenants/${SHOP}/plan`;
  const [first, second] = [await propose(about, { plan: 'harbour', version: 1, from: month, account: 'cust-0042' }), await propose(about, { from: month })];
  const { content } = await ok(PLATFORM, OTHER, `/platform/changes/${first.id}`);
  assert.deepEqual([content.current, content.wanted.plan.fee, content.wanted.from], [null, '100', month], 'the second person sees the whole plan');
  await decide(PLATFORM, OWNER, OTHER, first.id);
  assert.equal((await ask(PLATFORM, OTHER, `/platform/changes/${second.id}/decision`, { body: { approve: true } })).status, 409, 'it was asked over what is there no longer');
  const [set] = await world.ledger(SHOP, 'metering.plan.set');
  assert.deepEqual([(set?.data['plan'] as JsonObject)['fee'], set?.data['change'], set?.data['account']], ['100', first.id, 'cust-0042'], 'the tenant has it on its own record, whole');

  assert.equal(await addPlan(world, planWith('harbour', { fee: '900' })), 2);
  const now = await ok(SHOP, 'demo-business', '/plan');
  assert.deepEqual([now.plan.fee, now.plan.version, now.since, now.period], ['100', 1, month, month], 'the catalogue changes nothing a tenant agreed to');
  const next = monthOf(world.now() + toNextMonth(world.now()));
  await world.twoPeople(PLATFORM, OWNER, OTHER, about, { plan: 'harbour', version: 2, from: next });
  const later = await ok(SHOP, 'demo-business', '/plan');
  assert.deepEqual([later.plan.fee, later.later.map(({ from, plan }: any) => [from, plan.fee])], ['100', [[next, '900']]], 'a change has a date');
  await passes(world, toNextMonth(world.now()));
  assert.equal((await ok(SHOP, 'demo-business', '/plan')).plan.fee, '900');
  await world.server.caretaker.round();
  assert.equal((await give({ from: month })).status, 409, 'a month that is closed keeps its plan');
  assert.deepEqual((await onPlatform(world, 'billing.invoice.made')).map(({ period, total }) => [period, total]), [[month, '100']]);
});

test('each tenant sees its own and nobody else\'s, and what models cost is for the operator', async (t) => {
  const world = await early(t, { tenants: [SHOP, HOTEL] });
  const { ok, ask } = world;
  const month = monthOf(world.now());
  await givePlan(world, PLAN, month);
  const token = tokenOf(world);
  const session = await world.session(SHOP, token);
  assert.equal((await world.say(SHOP, session, 'where is my order DS-20417', { token })).json.status, 'answered');
  const call = { task: 'compose', route: 'now', provider: 'p', model: 'm', outcome: 'served', inputTokens: 80, outputTokens: 20, estimated: false, cost: '0.0003', currency: 'USD', latencyMs: 5, cached: false, fallbackDepth: 0, fallback: [], trace: {} } as const;
  for (let made = 0; made < 2; made += 1) await inTenant(world, () => world.server.modules.models.usage.record(tenantScope(SHOP), call));
  const shop = await ok(SHOP, 'demo-business', '/plan');
  assert.deepEqual([shop.figures.turns, shop.figures.conversations, shop.soFar.lines.map(({ what }: any) => what)[0]], [1, 1, 'fee']);
  const hotel = await ok(HOTEL, 'demo-business', '/plan');
  assert.deepEqual([hotel.plan, hotel.figures.turns, hotel.measures, hotel.soFar], [null, 0, [], undefined]);
  for (const path of ['/plan', '/plan/periods']) {
    assert.equal((await ask(HOTEL, 'demo-business', `${path}?tenantId=${SHOP}`)).status, 400, 'there is no field for another tenant');
    assert.equal((await ask(HOTEL, 'demo-desk', path)).status, 403);
  }
  await passes(world, toNextMonth(world.now()));
  await world.server.caretaker.round();
  const { items: [closed] } = await ok(SHOP, 'demo-business', '/plan/periods');
  assert.deepEqual([closed.period, closed.figures.turns, closed.plan.id, closed.invoice.state], [month, 1, 'harbour', 'ready']);
  assert.deepEqual((await ok(HOTEL, 'demo-business', '/plan/periods')).items.slice(0, 1).map(({ bill, invoice, figures }: any) => [bill, invoice, figures.turns]), [[null, null, 0]]);
  assert.doesNotMatch(JSON.stringify([shop, closed]), /"models"|inputTokens|costs/);

  const { items } = await ok(PLATFORM, 'demo-operator', '/platform/usage');
  assert.deepEqual(items.map(({ tenantId, plan }: any) => [tenantId, plan?.id ?? null]).sort(), [[HOTEL, null], [SHOP, 'harbour']]);
  const { models } = items.find(({ tenantId }: any) => tenantId === SHOP).lastClosed;
  assert.deepEqual([models.calls, models.inputTokens, models.outputTokens, models.costs], [2, 160, 40, ['0.0006 USD']]);
});

test('what became of an invoice is said by a person of the operator, with a reason, and the tenant sees it', async (t) => {
  const world = await early(t);
  const { ok, ask } = world;
  await givePlan(world, PLAN, monthOf(world.now()), { account: 'cust-0042' });
  await passes(world, toNextMonth(world.now()));
  await world.server.caretaker.round();
  const { items: [listed] } = await ok(PLATFORM, 'demo-operator', '/platform/invoices');
  const at = `/platform/invoices/${listed.invoice.id}`;
  const { invoice } = await ok(PLATFORM, 'demo-operator', at);
  assert.deepEqual([invoice.invoice.customer.account, invoice.invoice.total, invoice.state], ['cust-0042', '100', 'ready']);
  assert.equal((await ask(PLATFORM, 'demo-operator', `${at}/outcome`, { body: { outcome: 'paid', reason: 'for the test' } })).status, 403);
  assert.match((await ask(PLATFORM, OWNER, `${at}/outcome`, { body: { outcome: 'maybe', reason: 'for the test' } })).text, /an invoice is accepted, paid, refused, not_known/);
  await ok(PLATFORM, OWNER, `${at}/outcome`, { body: { outcome: 'not_known', reason: 'the bank does not answer' } });
  assert.equal((await ok(SHOP, 'demo-business', '/plan/periods')).items[0].invoice.state, 'not_known');
  await ok(PLATFORM, OWNER, `${at}/outcome`, { body: { outcome: 'paid', reason: 'it came' } });
  assert.deepEqual((await onPlatform(world, 'billing.invoice.moved')).slice(-1).map(({ from, to, reason }) => [from, to, reason]), [['not_known', 'paid', 'it came']]);
  const kept = JSON.stringify([listed, invoice]);
  assert.doesNotMatch(kept, /DS-|cust-1\b|sess/);
});

test('whoever runs the platform sees the time by which months are closed, and may say which day it is; a day that the server does not have is refused', async (t) => {
  const world = await early(t);
  const { ok, ask } = world;
  const day = (by: number): string => new Date(world.now() + by).toISOString().slice(0, 10);
  const say = (who: string, today: string) => ask(PLATFORM, who, '/platform/usage/time', { body: { today, reason: 'nobody was there' } });
  const before = (await ok(PLATFORM, 'demo-operator', '/platform/usage')).time;
  await world.later(40 * DAY);
  await world.server.caretaker.round();
  const { time } = await ok(PLATFORM, 'demo-operator', '/platform/usage');
  assert.deepEqual(time, { kept: before.kept, doubted: new Date(Date.parse(time.doubted)).toISOString() });
  assert.deepEqual([(await say('demo-operator', day(0))).status, (await say(OWNER, day(30 * DAY))).status], [403, 409]);
  await ok(PLATFORM, OWNER, '/platform/usage/time', { body: { today: day(0), reason: 'nobody was there' } });
  assert.equal((await ok(PLATFORM, 'demo-operator', '/platform/usage')).time.doubted, null);
  const [{ to, reason } = {}] = await onPlatform(world, 'metering.time.confirmed');
  assert.deepEqual([String(to).slice(0, 10), reason], [day(0), 'nobody was there']);
});

test('a plan without a channel keeps it from being switched on, and does not cut off one that is on', async (t) => {
  const world = await early(t, { off: true });
  const { ok, ask } = world;
  const wanted = { provider: 'offline', minutesPerDay: 60, reason: 'customers speak' };
  const month = monthOf(world.now());
  const plain = planWith('plain', { features: [], measures: {} });
  await givePlan(world, plain, month);
  const refused = await ask(SHOP, 'demo-admin', '/voice/changes', { body: { ...wanted, version: 0 } });
  assert.deepEqual([refused.status, /the plan of this tenant has no voice/.test(refused.text)], [409, true], refused.text);
  // Asked for before the plan came, and decided after it.
  await world.twoPeople(PLATFORM, OWNER, OTHER, `/platform/tenants/${SHOP}/plan`, { from: month });
  const { change } = await ok(SHOP, 'demo-admin', '/voice/changes', { body: { ...wanted, version: 0 } });
  await givePlan(world, plain, month);
  assert.equal((await ask(SHOP, 'demo-privacy', `/changes/${change.id}/decision`, { body: { approve: true } })).status, 409);

  await turnOn(world);
  const { version } = await ok(SHOP, 'demo-admin', '/voice');
  assert.notEqual((await world.call(SHOP, '/v1/disclosure', { body: {} })).json.voice, undefined, 'it is on, and stays so');
  assert.equal((await ask(SHOP, 'demo-admin', '/voice/changes', { body: { ...wanted, minutesPerDay: 30, version } })).status, 200, 'and may be set anew');
  assert.deepEqual((await ok(PLATFORM, 'demo-operator', '/platform/usage')).items[0].beyondPlan, ['voice'], 'the operator is told');
});

test('an erasure closes the last month and keeps its invoice at the platform; trouble with that is recorded and holds no erasure up', async (t) => {
  let broken = false;
  const world = await early(t, { tenants: [SHOP, HOTEL], settings: { invoicesKeptMonths: 12 }, wrapStore: watched((call, [, collection]) => {
    if (broken && call === 'documents.put' && collection === 'control.metering') throw new Error('the store is away');
  }) });
  const { ok, twoPeople } = world;
  const month = monthOf(world.now());
  await givePlan(world, PLAN, month);
  const version = await addPlan(world, PLAN);
  await twoPeople(PLATFORM, OWNER, OTHER, `/platform/tenants/${HOTEL}/plan`, { plan: 'harbour', version, from: month });
  const leave = async (tenant: string): Promise<void> => {
    const at = `/platform/tenants/${tenant}`;
    const { tenant: { id: _id, createdAt: _c, updatedAt: _u, ...record }, version: seen } = await ok(PLATFORM, OWNER, at);
    const { version: last } = await ok(PLATFORM, OWNER, at, { method: 'PUT', body: { tenant: { ...record, status: 'suspended' }, version: seen } });
    await world.later(QUIET);
    await twoPeople(PLATFORM, OWNER, OTHER, `${at}/erase`, { version: last });
    assert.equal((await world.ask(PLATFORM, OWNER, at)).status, 404);
  };
  await leave(SHOP);
  const [made] = await onPlatform(world, 'billing.invoice.made');
  assert.deepEqual([made?.['tenantId'], made?.['period'], typeof (made?.['closing'] as JsonObject)['hash']], [SHOP, month, 'object']);
  await world.server.caretaker.round();
  assert.equal((await ok(PLATFORM, 'demo-operator', '/platform/invoices')).items[0].state, 'ready', 'and it is still sent');
  assert.deepEqual(await onPlatform(world, 'platform.tenant.usage_not_settled'), []);
  broken = true;
  await leave(HOTEL);
  assert.equal((await onPlatform(world, 'platform.tenant.usage_not_settled')).length, 1);
  assert.equal((await onPlatform(world, 'platform.tenant.erased')).length, 2);
  // It goes when the time that the operator set is over, although the tenant is long gone.
  const invoices = async (): Promise<number> => (await ok(PLATFORM, 'demo-operator', '/platform/invoices')).items.length;
  assert.equal(await invoices(), 1);
  broken = false;
  await passes(world, 396 * DAY);
  await world.server.caretaker.round();
  assert.deepEqual([await invoices(), (await onPlatform(world, 'billing.invoice.removed')).map(({ tenantId }) => tenantId)], [0, [SHOP]]);
});
