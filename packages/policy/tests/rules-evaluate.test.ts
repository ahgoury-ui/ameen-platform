/**
 * Rule evaluation, as tables. Each row is one request against one small rule set, with the effect
 * and the reasons it must produce. Evaluation is pure, so nothing here needs storage or a clock.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue, PolicyEffect, PolicyRequest } from '@ameen/kernel';
import { EFFECT_PRECEDENCE, evaluateCondition, evaluateRules, factsOf, loadRuleSet, type Condition, type RuleSet, type Truth } from '../src/index.js';
import { START, action, request } from './fakes.js';

const cmp = (field: string, op: string, value: JsonValue): Condition => ({ field, op, value } as Condition);
const UNKNOWN = undefined;

/** One comparison against one request. Friday 2026-12-25 01:30 in Dubai is Thursday 21:30 UTC. */
const NIGHT = Date.parse('2026-12-24T21:30:00.000Z');
const base = request({
  args: { total: '120.50', count: 3, note: 'gift wrap', tags: ['fragile', 'gift'], express: true, nested: { region: 'north' }, big: 0.1 + 0.2, textual: '0120.5' },
  context: { mandate: { id: 'm-1', limit: '500.00' } },
  channel: { kind: 'web', address: 'widget-7' },
});

const COMPARISONS: readonly [name: string, condition: Condition, expected: Truth, over?: Partial<PolicyRequest>][] = [
  ['eq text', cmp('channel.kind', 'eq', 'web'), true],
  ['eq text, other', cmp('channel.kind', 'eq', 'voice'), false],
  ['eq is exact about case', cmp('channel.kind', 'eq', 'Web'), false],
  ['eq of two texts in decimal form compares their values, not their spelling', cmp('args.total', 'eq', '120.5'), true],
  ['eq decimal when the rule gives a number', cmp('args.total', 'eq', 120.5), true],
  ['eq number fact against decimal text', cmp('args.count', 'eq', '3.0'), true],
  ['eq text that is not a number against a number is unknown, not false', cmp('args.note', 'eq', 5), UNKNOWN],
  ['eq boolean', cmp('args.express', 'eq', true), true],
  ['eq on an object is unknown', cmp('args.nested', 'eq', 'north'), UNKNOWN],
  ['eq on a missing fact is unknown', cmp('args.missing', 'eq', 'x'), UNKNOWN],
  ['eq on a number that is not exact is unknown', cmp('args.big', 'eq', '0.3'), UNKNOWN],
  ['neq', cmp('channel.kind', 'neq', 'voice'), true],
  ['neq on a missing fact is unknown, not true', cmp('args.missing', 'neq', 'x'), UNKNOWN],
  ['in', cmp('channel.kind', 'in', ['voice', 'web']), true],
  ['in, absent', cmp('channel.kind', 'in', ['voice', 'chat']), false],
  ['not_in', cmp('channel.kind', 'not_in', ['voice', 'chat']), true],
  ['not_in on a missing fact is unknown', cmp('args.missing', 'not_in', ['a']), UNKNOWN],
  ['gt decimal', cmp('args.total', 'gt', '120.49'), true],
  ['gt at the boundary', cmp('args.total', 'gt', '120.50'), false],
  ['gte at the boundary', cmp('args.total', 'gte', '120.5'), true],
  ['lt', cmp('args.total', 'lt', '1000'), true],
  ['lte at the boundary', cmp('args.total', 'lte', '120.500'), true],
  ['numbers are compared as numbers, not as text', cmp('args.total', 'gt', '99'), true],
  ['gt on a text that is not a decimal is unknown', cmp('args.note', 'gt', '1'), UNKNOWN],
  ['gt on a text with a leading zero is unknown', cmp('args.textual', 'gt', '1'), UNKNOWN],
  ['gt on an inexact number is unknown', cmp('args.big', 'gt', '0'), UNKNOWN],
  ['between, inside', cmp('args.total', 'between', ['100', '200']), true],
  ['between includes both ends', cmp('args.count', 'between', [3, 3]), true],
  ['between, outside', cmp('args.total', 'between', ['0', '120.49']), false],
  ['exists true', cmp('args.note', 'exists', true), true],
  ['exists true on a missing fact is false, never unknown', cmp('args.missing', 'exists', true), false],
  ['exists false on a missing fact', cmp('args.missing', 'exists', false), true],
  ['exists reaches into context', cmp('context.mandate.id', 'exists', true), true],
  ['a path does not climb the prototype', cmp('args.constructor', 'exists', true), false],
  ['a path does not read through a text', cmp('args.note.length', 'exists', true), false],
  ['starts_with', cmp('args.note', 'starts_with', 'gift'), true],
  ['ends_with', cmp('args.note', 'ends_with', 'gift'), false],
  ['starts_with on a number is unknown', cmp('args.count', 'starts_with', '3'), UNKNOWN],
  ['contains in a text', cmp('args.note', 'contains', 'ft wr'), true],
  ['contains in a list', cmp('args.tags', 'contains', 'gift'), true],
  ['contains in a list, absent', cmp('args.tags', 'contains', 'heavy'), false],
  ['contains on a number is unknown', cmp('args.count', 'contains', '3'), UNKNOWN],
  ['auth level has an order', cmp('customer.authLevel', 'gte', 'identified'), true],
  ['auth level below', cmp('customer.authLevel', 'gte', 'step_up'), false],
  ['auth level of an anonymous customer', cmp('customer.authLevel', 'lt', 'identified'), true, { customer: { authLevel: 'anonymous' } }],
  ['customer id of an anonymous customer is missing', cmp('customer.id', 'eq', 'cust-7'), UNKNOWN, { customer: { authLevel: 'anonymous' } }],
  ['risk tier has an order', cmp('action.riskTier', 'gte', 'medium'), true],
  ['risk tier above', cmp('action.riskTier', 'gt', 'medium'), false],
  ['risk tier in a pair', cmp('action.riskTier', 'between', ['high', 'critical']), true, { action: action({ riskTier: 'critical' }) }],
  ['action access', cmp('action.access', 'eq', 'write'), true],
  ['action id by its start', cmp('action.id', 'starts_with', 'orders.'), true],
  ['strategy level has an order', cmp('strategy.level', 'lte', 'L2'), false],
  ['actor kind', cmp('actor.kind', 'eq', 'agent'), true],
  ['who the actor works for', cmp('actor.onBehalfOf.kind', 'eq', 'customer'), true],
  ['an actor that works for nobody', cmp('actor.onBehalfOf.kind', 'exists', false), true, { actor: { kind: 'staff', id: 's-1' } }],
  ['session id', cmp('session.id', 'eq', 'sess-1'), true],
  ['channel address', cmp('channel.address', 'ends_with', '-7'), true],
  ['amount from the slot of type amount', cmp('amount.value', 'gt', '120'), true],
  ['amount as an object with a currency', cmp('amount.currency', 'eq', 'AED'), true, { args: { total: { value: '75.00', currency: 'AED' } } }],
  ['amount as an object, its value', cmp('amount.value', 'lte', '75'), true, { args: { total: { value: '75.00', currency: 'AED' } } }],
  ['amount that is a word is missing', cmp('amount.value', 'gt', '0'), UNKNOWN, { args: { total: 'lots' } }],
  ['amount of an action without such a slot is missing', cmp('amount.value', 'exists', true), false, { action: action({ slots: [] }) }],
  ['time: hour in the zone, not in UTC', cmp('time.hour', 'eq', 1), true],
  ['time: minute', cmp('time.minute', 'eq', 30), true],
  ['time: the day has already changed in the zone', cmp('time.dayOfWeek', 'eq', 5), true],
  ['time: date in the zone', cmp('time.date', 'eq', '2026-12-25'), true],
  ['time: dates have an order', cmp('time.date', 'between', ['2026-12-25', '2026-12-31']), true],
  ['time_between across midnight', cmp('time.clock', 'time_between', ['22:00', '06:00']), true],
  ['time_between by day', cmp('time.clock', 'time_between', ['06:00', '22:00']), false],
  ['time_between starts at its first minute', cmp('time.clock', 'time_between', ['01:30', '02:00']), true],
  ['time_between ends before its last minute', cmp('time.clock', 'time_between', ['01:00', '01:30']), false],
];

test('comparisons, one by one', () => {
  for (const [name, condition, expected, over] of COMPARISONS) {
    const facts = factsOf({ ...base, ...over }, NIGHT, { timeZone: 'Asia/Dubai' });
    assert.equal(evaluateCondition(condition, facts), expected, name);
  }
});

const T = cmp('channel.kind', 'eq', 'web');
const F = cmp('channel.kind', 'eq', 'voice');
const U = cmp('args.missing', 'eq', 'x');

const LOGIC: readonly [name: string, condition: Condition, expected: Truth][] = [
  ['all of true', { all: [T, T] }, true],
  ['all with one false', { all: [T, F] }, false],
  ['all with one unknown', { all: [T, U] }, UNKNOWN],
  ['in all, false beats unknown', { all: [U, F] }, false],
  ['any with one true', { any: [F, T] }, true],
  ['any of false', { any: [F, F] }, false],
  ['any with one unknown', { any: [F, U] }, UNKNOWN],
  ['in any, true beats unknown', { any: [U, T] }, true],
  ['not true', { not: T }, false],
  ['not false', { not: F }, true],
  ['not unknown stays unknown', { not: U }, UNKNOWN],
  ['a guard makes a missing fact false', { all: [cmp('args.missing', 'exists', true), U] }, false],
  ['nested', { any: [{ all: [T, { not: F }] }, U] }, true],
];

test('all, any and not over true, false and unknown', () => {
  const facts = factsOf(base, NIGHT, {});
  for (const [name, condition, expected] of LOGIC) assert.equal(evaluateCondition(condition, facts), expected, name);
});

test('without a zone there is no time, so a time fact is missing', () => {
  assert.equal(evaluateCondition(cmp('time.hour', 'exists', true), factsOf(base, NIGHT, {})), false);
});

interface Row {
  readonly name: string;
  readonly rules: readonly JsonObject[];
  readonly settings?: Partial<RuleSet>;
  readonly over?: Partial<PolicyRequest>;
  readonly effect: PolicyEffect;
  /** `ruleId:code` of each reason, in order. */
  readonly reasons: readonly string[];
}

const r = (id: string, effect: PolicyEffect, when: Condition, extra: JsonObject = {}): JsonObject => ({ id, effect, when: when as unknown as JsonObject, ...extra });
const ALWAYS = cmp('action.id', 'exists', true);

const DECISIONS: readonly Row[] = [
  { name: 'no rules: the default is deny', rules: [], effect: 'deny', reasons: [':no_rule_matched'] },
  { name: 'no rule matches: deny', rules: [r('a', 'allow', F)], effect: 'deny', reasons: [':no_rule_matched'] },
  { name: 'no rule matches and the set says escalate', rules: [r('a', 'allow', F)], settings: { defaultEffect: 'escalate' }, effect: 'escalate', reasons: [':no_rule_matched'] },
  { name: 'one allow rule matches', rules: [r('a', 'allow', T)], effect: 'allow', reasons: ['a:rule_matched'] },
  { name: 'the reason code of the rule is reported', rules: [r('a', 'allow', T, { reason: { code: 'reads_are_open', message: 'Reading is allowed.' } })], effect: 'allow', reasons: ['a:reads_are_open'] },
  { name: 'deny beats allow, whatever the order', rules: [r('a', 'allow', T), r('b', 'deny', T)], effect: 'deny', reasons: ['b:rule_matched'] },
  { name: 'deny beats allow, the other way round', rules: [r('b', 'deny', T), r('a', 'allow', T)], effect: 'deny', reasons: ['b:rule_matched'] },
  { name: 'deny beats escalate', rules: [r('a', 'escalate', T), r('b', 'deny', T)], effect: 'deny', reasons: ['b:rule_matched'] },
  { name: 'escalate beats step_up', rules: [r('a', 'step_up', T), r('b', 'escalate', T)], over: { customer: { id: 'cust-7', authLevel: 'identified' } }, effect: 'escalate', reasons: ['b:rule_matched'] },
  { name: 'step_up beats confirm', rules: [r('a', 'confirm', T), r('b', 'step_up', T)], over: { customer: { id: 'cust-7', authLevel: 'identified' } }, effect: 'step_up', reasons: ['b:rule_matched'] },
  { name: 'confirm beats allow', rules: [r('a', 'allow', T), r('b', 'confirm', T)], effect: 'confirm', reasons: ['b:rule_matched'] },
  { name: 'every rule with the winning effect is a reason', rules: [r('a', 'deny', T), r('b', 'allow', T), r('c', 'deny', T)], effect: 'deny', reasons: ['a:rule_matched', 'c:rule_matched'] },
  { name: 'a rule that does not match is not a reason', rules: [r('a', 'deny', F), r('b', 'allow', T)], effect: 'allow', reasons: ['b:rule_matched'] },
  { name: 'an allow rule that cannot be evaluated does not allow', rules: [r('a', 'allow', U)], effect: 'deny', reasons: [':no_rule_matched'] },
  { name: 'a deny rule that cannot be evaluated denies', rules: [r('a', 'allow', ALWAYS), r('b', 'deny', cmp('args.missing', 'gt', '1000'))], effect: 'deny', reasons: ['b:rule_unevaluable'] },
  { name: 'leaving the amount out does not get past a ceiling rule', rules: [r('a', 'allow', ALWAYS), r('b', 'deny', cmp('amount.value', 'gt', '1000'))], over: { args: { orderId: 'o-1' } }, effect: 'deny', reasons: ['b:rule_unevaluable'] },
  { name: 'sending the amount as a word does not get past it either', rules: [r('a', 'allow', ALWAYS), r('b', 'deny', cmp('amount.value', 'gt', '1000'))], over: { args: { total: 'one' } }, effect: 'deny', reasons: ['b:rule_unevaluable'] },
  { name: 'a confirm rule that cannot be evaluated asks for confirmation', rules: [r('a', 'allow', ALWAYS), r('b', 'confirm', cmp('args.missing', 'gt', '100'))], effect: 'confirm', reasons: ['b:rule_unevaluable'] },
  { name: 'a guarded rule simply does not match when the fact is absent', rules: [r('a', 'allow', ALWAYS), r('b', 'deny', { all: [cmp('args.missing', 'exists', true), cmp('args.missing', 'gt', '1000')] })], effect: 'allow', reasons: ['a:rule_matched'] },
  { name: 'step_up does not apply to a customer already at that level', rules: [r('a', 'allow', ALWAYS), r('b', 'step_up', ALWAYS, { requiredAuthLevel: 'authenticated' })], effect: 'allow', reasons: ['a:rule_matched'] },
  { name: 'step_up applies below that level', rules: [r('a', 'allow', ALWAYS), r('b', 'step_up', ALWAYS, { requiredAuthLevel: 'authenticated' })], over: { customer: { id: 'cust-7', authLevel: 'identified' } }, effect: 'step_up', reasons: ['b:rule_matched'] },
  { name: 'step_up without a level means the highest', rules: [r('a', 'allow', ALWAYS), r('b', 'step_up', ALWAYS)], effect: 'step_up', reasons: ['b:rule_matched'] },
  { name: 'writes above an amount are confirmed', rules: [r('reads', 'allow', cmp('action.access', 'eq', 'read')), r('small', 'allow', cmp('amount.value', 'lte', '100')), r('large', 'confirm', cmp('amount.value', 'gt', '100'))], effect: 'confirm', reasons: ['large:rule_matched'] },
  { name: 'the same set allows a small amount', rules: [r('small', 'allow', cmp('amount.value', 'lte', '100')), r('large', 'confirm', cmp('amount.value', 'gt', '100'))], over: { args: { total: '100.00' } }, effect: 'allow', reasons: ['small:rule_matched'] },
  { name: 'an anonymous customer is denied a write', rules: [r('a', 'allow', ALWAYS), r('anon', 'deny', { all: [cmp('action.access', 'eq', 'write'), cmp('customer.authLevel', 'lt', 'identified')] })], over: { customer: { authLevel: 'anonymous' } }, effect: 'deny', reasons: ['anon:rule_matched'] },
  { name: 'a channel is escalated at night in the zone', rules: [r('a', 'allow', ALWAYS), r('night', 'escalate', { all: [cmp('channel.kind', 'eq', 'web'), cmp('time.clock', 'time_between', ['22:00', '06:00'])] }, { queue: 'night-desk' })], settings: { timeZone: 'Asia/Dubai' }, effect: 'escalate', reasons: ['night:rule_matched'] },
  { name: 'the same rule in another zone sees the evening', rules: [r('a', 'allow', ALWAYS), r('night', 'escalate', cmp('time.clock', 'time_between', ['22:00', '06:00']))], settings: { timeZone: 'UTC' }, effect: 'allow', reasons: ['a:rule_matched'] },
  { name: 'the amount can be bound to another field', rules: [r('big', 'deny', cmp('amount.value', 'gt', '100')), r('a', 'allow', ALWAYS)], settings: { amount: { field: 'args.refund.value' } }, over: { args: { total: '500', refund: { value: '20.00' } } }, effect: 'allow', reasons: ['a:rule_matched'] },
];

test('decisions, one request against one rule set', () => {
  for (const row of DECISIONS) {
    const loaded = loadRuleSet({ schema: 1, version: 'table', rules: row.rules, ...row.settings });
    const outcome = evaluateRules(loaded, request({ at: new Date(NIGHT).toISOString(), ...row.over }), NIGHT);
    assert.equal(outcome.effect, row.effect, row.name);
    assert.deepEqual(outcome.reasons.map((reason) => `${reason.ruleId ?? ''}:${reason.code}`), row.reasons, row.name);
  }
});

test('precedence is one written order, most restrictive first, and holds for every pair', () => {
  assert.deepEqual([...EFFECT_PRECEDENCE], ['deny', 'escalate', 'step_up', 'confirm', 'allow']);
  const anonymous = request({ customer: { authLevel: 'anonymous' } });
  for (const [high, strong] of EFFECT_PRECEDENCE.entries()) {
    for (const weak of EFFECT_PRECEDENCE.slice(high + 1)) {
      for (const order of [[strong, weak], [weak, strong]] as const) {
        const loaded = loadRuleSet({ schema: 1, version: 'pair', rules: order.map((effect, index) => r(`r${index}`, effect, ALWAYS)) });
        assert.equal(evaluateRules(loaded, anonymous, START).effect, strong, `${order.join(' then ')}`);
      }
    }
  }
});

test('a message is reported with a matched rule and not with one that could not be evaluated', () => {
  const reason = { code: 'too_large', message: 'Too large.' };
  const loaded = loadRuleSet({ schema: 1, version: 'm', rules: [r('big', 'deny', cmp('amount.value', 'gt', '100'), { reason })] });
  assert.deepEqual(evaluateRules(loaded, request(), START).reasons, [{ code: 'too_large', ruleId: 'big', message: 'Too large.' }]);
  assert.deepEqual(evaluateRules(loaded, request({ args: {} }), START).reasons, [{ code: 'rule_unevaluable', ruleId: 'big' }]);
});
