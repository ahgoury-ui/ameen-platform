/** What a plan can say, what it can never say, and what it makes of the figures of a month. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { NO_FIGURES, type Figures } from '@ameen/trust';
import { FEATURES, MAY_STOP, linesOf, readPlan, standingOf, usedOf, type Plan } from '../src/metering/plans.js';
import { PLAN } from './metering-kit.js';

const with_ = (more: object): unknown => ({ ...PLAN, ...more });
const measure = (name: string, terms: unknown): unknown => with_({ measures: { [name]: terms } });
const figures = (more: Partial<Figures>): Figures => ({ ...NO_FIGURES, ...more });
const refused = (value: unknown, pattern: RegExp): void => assert.throws(() => readPlan(value), pattern, JSON.stringify(value));

test('nothing that protects a tenant or its customers can be part of a plan, neither as a feature nor as something that is measured', () => {
  assert.deepEqual([...FEATURES], ['voice', 'whatsapp', 'calls'], 'a feature is added here only when it protects nobody');
  assert.deepEqual([...MAY_STOP], ['conversations', 'turns', 'voiceMinutes', 'callMinutes'], 'and what stops is never in the middle of an action');
  for (const name of ['erasure', 'access_requests', 'export', 'archive', 'ledger', 'kill_switch', 'sign_in', 'audit', 'retention', 'consent', 'handoff', 'evidence', 'Voice', '__proto__']) {
    refused(with_({ features: [name] }), /features are of/);
    refused(measure(`${name}x`, { included: 1, above: { price: '1' } }), /nothing a plan can name/);
  }
  refused({ ...PLAN, note: 'no erasure' }, /has no field note/);
});

test('an action and a message are charged or left alone, and never stopped', () => {
  for (const name of ['actions', 'messages.web', 'messages.whatsapp', 'messages.call']) refused(measure(name, { included: 1, above: 'stop' }), /cannot stop anything/);
  for (const name of MAY_STOP) assert.equal(readPlan(measure(name, { included: 1, above: 'stop' })).measures[name]?.above, 'stop');
});

test('what a model costs is no measure of a plan, and neither is a channel nobody knows', () => {
  for (const name of ['models', 'tokens', 'cost', 'inputTokens', 'reads', 'late', 'messages.not_known', 'messages.', 'messages.A B', 'heardMs']) refused(measure(name, { included: 1, above: { price: '1' } }), /nothing a plan can name/);
});

test('amounts are exact text and counts whole numbers; anything else is refused with what is wrong', () => {
  for (const price of ['-1', '1e3', '1,5', '.5', '01', '1.1234567', '', 'free', 1, null]) {
    refused(measure('turns', { included: 1, above: { price } }), /the price of turns is not usable/);
    refused(with_({ fee: price }), /the fee is not usable/);
  }
  for (const included of [-1, 1.5, '3', Number.NaN, 1e10]) refused(measure('turns', { included, above: { price: '1' } }), /not a whole number/);
  for (const [more, pattern] of [
    [{ id: 'No Spaces' }, /the id/], [{ currency: 'dollar' }, /the currency/], [{ edition: 'free' }, /the edition/], [{ title: { en: 'Only one' } }, /names no ar/], [{ title: { en: ' ', ar: 'x' } }, /a title/],
    [{ features: ['voice', 'voice'] }, /features/], [{ warnAtPercent: 100 }, /warnAtPercent/], [{ measures: [] }, /the measures/],
  ] as const) refused(with_(more), pattern);
  for (const value of [null, [], 'plan', 3]) refused(value, /not an object/);
});

test('lines are exact, in one order, and never below nothing', () => {
  const plan = readPlan({ ...PLAN, fee: '99.90', measures: { turns: { included: 10, above: { price: '0.1' } }, actions: { included: 0, above: { price: '0.333333' } }, voiceMinutes: { included: 1, above: { price: '0.07' } }, 'messages.whatsapp': { included: 5, above: { price: '0.01' } }, conversations: { included: 2, above: 'stop' } } });
  const used = figures({ turns: 13, actions: 3, heardMs: 60_001, spokenMs: 60_000, messages: { whatsapp: -2, web: 9 }, conversations: 7 });
  const bill = linesOf(plan, used);
  assert.deepEqual(bill.lines.map(({ what, used: count, above, amount }) => [what, count, above, amount]), [
    ['fee', 1, 1, '99.9'], ['actions', 3, 3, '0.999999'], ['conversations', 7, 0, '0'], ['messages.whatsapp', 0, 0, '0'], ['turns', 13, 3, '0.3'], ['voiceMinutes', 3, 2, '0.14'],
  ]);
  assert.equal(bill.total, '101.339999');
  const { measures } = plan;
  const turned: Plan = { ...plan, measures: Object.fromEntries(Object.entries(measures).reverse()) };
  assert.deepEqual(linesOf(turned, used), bill, 'the order in which a plan was written says nothing');
  assert.equal(linesOf(readPlan(measure('turns', { included: 0, above: { price: '0.000001' } })), figures({ turns: 1_000_000_000 })).total, '1010');
});

test('minutes are begun once for the whole month, not once for every sound', () => {
  assert.equal(usedOf(figures({ heardMs: 1 }), 'voiceMinutes'), 1);
  assert.deepEqual([60_000, 60_001].map((callMs) => usedOf(figures({ callMs, heardMs: 600_000 }), 'callMinutes')), [1, 2], 'calls are a measure of their own');
  assert.equal(usedOf(figures({ heardMs: 30_000, spokenMs: 30_000 }), 'voiceMinutes'), 1);
  assert.equal(usedOf(figures({}), 'messages.constructor'), 0);
});

test('a tenant is told at the part the plan says, and when everything is used', () => {
  const plan = readPlan(measure('turns', { included: 10, above: 'stop' }));
  assert.deepEqual([7, 8, 9, 10, 11].map((turns) => standingOf(plan, figures({ turns }), 'turns')), ['within', 'near', 'near', 'reached', 'reached']);
  assert.equal(standingOf({ ...plan, warnAtPercent: 50 }, figures({ turns: 5 }), 'turns'), 'near');
  assert.equal(standingOf(plan, figures({ actions: 99 }), 'actions'), 'within', 'of what the plan does not name nobody is told');
});

test('the example plans can be used as they are, are in no real money, and say that they are examples', () => {
  const folder = join(import.meta.dirname, '../../../docs/guides/example-plans');
  const files = readdirSync(folder);
  assert.ok(files.length >= 3);
  const plans = files.map((file) => readPlan(JSON.parse(readFileSync(join(folder, file), 'utf8'))));
  for (const [index, plan] of plans.entries()) {
    assert.equal(`${plan.id}.json`, files[index]);
    assert.equal(plan.currency, 'XTS');
    assert.match(String(plan.title['en']), /example/);
  }
  assert.deepEqual(new Set(plans.map(({ edition }) => edition)), new Set(['cloud', 'dedicated', 'private']));
});
