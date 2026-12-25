import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { monthlyInstalment } from '../hooks/finance.js';
import { HOOKS } from '../hooks/index.js';

const DATA = new URL('../data/', import.meta.url);
const tables = (): Record<string, any> => Object.fromEntries(readdirSync(DATA).map((name) => [name.replace('.json', ''), JSON.parse(readFileSync(new URL(name, DATA), 'utf8')) as JsonValue]));
const hooks = HOOKS.create(tables());
const run = async (name: string, args: JsonObject = {}): Promise<any> => hooks[name]?.({} as never, { args } as never);

test('an instalment is worked out by the annuity formula', () => {
  assert.equal(monthlyInstalment(100000, 6, 10), 1110);
  assert.equal(monthlyInstalment(1200, 0, 1), 100);
  assert.equal(monthlyInstalment(0, 5, 3), 0);
});

test('an instalment keeps to the longest term, says when a limit is passed, and is an indication', async () => {
  const home = await run('home-instalment', { amount: '800000', years: 30 });
  assert.deepEqual([home.years, home.monthly, home.withinLimit, home.status], [20, monthlyInstalment(800000, 5.25, 20), true, 'indication']);
  assert.match(home.disclaimer.en, /indication/);
  // Who does not say a residency gets the smaller limit.
  assert.equal((await run('home-instalment', { amount: 3000000 })).withinLimit, false);
  assert.equal((await run('home-instalment', { amount: 3000000, residency: 'citizen' })).withinLimit, true);
  assert.ok((await run('auto-instalment', { amount: 50000, used: true })).monthly > (await run('auto-instalment', { amount: 50000 })).monthly);
});

test('affordability needs the lowest income of the product and at most half of the income in instalments', async () => {
  const ask = (more: JsonObject) => run('eligibility', { product: 'auto', ...more });
  assert.equal((await ask({ monthlyIncome: 5999 })).status, 'needs_review');
  assert.equal((await ask({ monthlyIncome: 6000 })).status, 'looks_possible');
  const { neededIncome, monthly } = await ask({ monthlyIncome: 1, amount: 300000 });
  assert.equal(neededIncome, Math.ceil(monthly / 0.5 / 100) * 100);
  assert.equal((await ask({ monthlyIncome: neededIncome, amount: 300000 })).status, 'looks_possible');
  assert.equal((await ask({ monthlyIncome: neededIncome - 1, amount: 300000 })).status, 'needs_review');
  assert.equal((await ask({ monthlyIncome: 900000, amount: 800000 })).status, 'needs_review', 'above the limit of a resident');
});

test('advice finds the product by what is wanted, or asks', async () => {
  const roadster = await run('finance-advice', { need: 'I want to buy a Demo Roadster' });
  assert.deepEqual([roadster.item, roadster.price, roadster.amount, roadster.products[0].kind], ['Demo Roadster', 300000, 255000, 'auto']);
  assert.equal((await run('finance-advice', { need: 'help me buy a villa' })).products[0].kind, 'home');
  const vague = await run('finance-advice', { need: 'I need money' });
  assert.deepEqual([vague.status, vague.products.length, typeof vague.nextQuestion.ar], ['needs_answer', 3, 'string']);
  assert.ok((await run('finance-advice', { need: 'which documents do I need for a car' })).steps.length > 0);
  assert.equal((await run('finance-advice', { need: 'a car', amount: 100000, monthlyIncome: 50000 })).looksPossible, true);
  assert.deepEqual((await run('auto-products')).products.map((item: { kind: string }) => item.kind), ['auto']);
  assert.equal((await run('finance-products')).products.length, 3);
});

test('no question about Sharia is ever ruled on: a personal, a new and an unknown one go to a specialist', async () => {
  for (const question of ['give me a fatwa', 'is crypto halal', 'is interest haram for me', 'my divorce and riba', 'something else entirely', '', 'أريد فتوى عن الربا']) {
    const answer = await run('guidance', { question });
    assert.equal(answer.status, 'referred', question);
    assert.match(answer.text.en, /specialist/);
  }
  assert.equal((await run('specialist-referral', { question: 'is riba haram' })).status, 'referred');
  const general = await run('guidance', { question: 'is riba haram' });
  assert.deepEqual([general.status, general.topic], ['general_information', 'interest']);
  for (const name of Object.keys(hooks).filter((hook) => /guidance|referral|structure|zakat/.test(hook))) {
    const { disclaimer } = await run(name, { question: 'is riba haram', product: 'car finance' });
    assert.match(disclaimer.en, /not a ruling/, name);
    assert.match(disclaimer.ar, /ليس فتوى|وليس فتوى/, name);
  }
});

test('the structure of a product is described as the bank describes it, with what a customer holds', async () => {
  const answer = await run('product-structure', { product: 'is car finance sharia compliant', holdings: 'Goal Savings, Something Else' });
  assert.equal(answer.product.structure, 'murabaha');
  assert.deepEqual(answer.holdings.map((item: { structure: string }) => item.structure), ['mudaraba', 'unknown']);
  assert.equal((await run('product-structure', { product: 'a thing nobody knows' })).status, 'referred');
});

test('zakat is estimated above the threshold only, after debts that are due', async () => {
  const { threshold } = await run('zakat-threshold');
  assert.equal(threshold, 21250);
  assert.equal((await run('zakat-estimate', { savings: 21249.99 })).estimate, 0);
  assert.equal((await run('zakat-estimate', { savings: '21250' })).estimate, 531.25);
  const all = await run('zakat-estimate', { savings: 10000, goldGrams: 100, silverGrams: 1000, tradeGoods: 5000, debtsDue: 3000 });
  assert.deepEqual([all.total, all.estimate], [40000, 1000]);
  assert.deepEqual((({ total, reached }) => [total, reached])(await run('zakat-estimate', { savings: 10, debtsDue: 500 })), [0, false]);
});

test('a suggestion is made only when nothing speaks against it and the facts are there', async () => {
  const facts = { signals: 'none', available: 60000, cards: 0, finances: 0, holds: '' };
  assert.equal((await run('next-best-action', facts)).rule, 'idle-balance');
  assert.equal((await run('next-best-action', { ...facts, holds: 'goal_savings' })).rule, 'no-card');
  assert.equal((await run('next-best-action', { ...facts, offered: 'idle-balance, no-card' })).rule, 'travel-card');
  assert.equal((await run('next-best-action', { signals: 'none', preference: 'strong' })).rule, 'family-takaful');
  for (const signals of ['complaint', 'fraud', 'frustrated', 'write_flow', 'active_goal', 'financing', 'none, complaint', 'something new', '']) assert.deepEqual(await run('next-best-action', { ...facts, signals }), { status: 'none' }, signals);
  assert.deepEqual(await run('next-best-action', { signals: 'none' }), { status: 'none' });
  assert.deepEqual(await run('next-best-action', { signals: 'none', cards: 0 }), { status: 'none' });
});

test('a table that is not usable stops the pack from loading', () => {
  const spoiled = (change: (data: Record<string, any>) => void) => () => {
    const data = tables();
    change(data);
    HOOKS.create(data);
  };
  for (const change of [
    (d) => delete d['zakat'], (d) => (d['zakat'].rate = 2.5), (d) => (d['zakat'].goldPerGram = '250'), (d) => (d['finance-products'].products[0].ratePct = -1), (d) => d['finance-products'].products.pop(),
    (d) => (d['sharia-guidance'].referWhen = []), (d) => (d['sharia-guidance'].topics[0].match = ['(a+)+']), (d) => delete d['sharia-guidance'].disclaimer, (d) => (d['next-best-action'].rules[0].when = {}),
  ] as ((data: Record<string, any>) => void)[]) assert.throws(spoiled(change));
  assert.doesNotThrow(spoiled(() => {}));
});
