/**
 * A fact of a type the operand does not expect is unknown for every operator, never "not equal":
 * a restricting rule on it applies, an allow rule on it does not. Added after review round 1,
 * where a deny rule on `args.x eq true` let "true" and 1 through.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonValue } from '@ameen/kernel';
import { evaluateCondition, evaluateRules, factsOf, loadRuleSet, type Condition, type RuleSet } from '../src/index.js';
import { START, request } from './fakes.js';

const cmp = (op: string, value: JsonValue): Condition => ({ field: 'args.x', op, value } as Condition);
const OBJECT = { v: 'a' };

/** operator, operand, facts of a type that operand does not expect */
const WRONG: readonly [op: string, operand: JsonValue, facts: readonly JsonValue[]][] = [
  ['eq', true, ['true', 'TRUE', 1, 0, 'yes', [true], OBJECT]],
  ['neq', true, ['true', 1, [true], OBJECT]],
  ['eq', false, ['false', 0, '', [false]]],
  ['eq', 5, ['5 ', ' 5', '+5', '05', '5.', '0x5', '5e0', 'five', true, [5], OBJECT]],
  ['neq', 5, ['5 ', 'five', true, [5]]],
  ['eq', 1000, ['1e3', '1,000', '1 000', true]],
  ['eq', '100', ['100 ', 'abc', true, ['100'], OBJECT]],
  ['eq', 'gold', [5, 0, true, false, ['gold'], OBJECT]],
  ['neq', 'gold', [5, true, ['gold'], OBJECT]],
  ['in', [true], ['true', 1, [true]]],
  ['not_in', [true], ['true', 1, [true]]],
  ['in', [1, 2], ['1 ', 'x', true, [1]]],
  ['not_in', [1, 2], ['3 ', 'x', true]],
  ['in', ['a', 'b'], [1, true, ['a'], OBJECT]],
  ['not_in', ['a', 'b'], [1, true, ['c'], OBJECT]],
  ['gt', 5, ['abc', '6 ', '1e3', true, [6], OBJECT]],
  ['gte', '5', ['abc', '6 ', true, [6]]],
  ['lt', 5, ['abc', '4 ', true, [4], OBJECT]],
  ['lte', '5', ['abc', '4 ', false, [4]]],
  ['between', [1, 10], ['abc', '5 ', true, [5], OBJECT]],
  ['starts_with', 'a', [5, true, ['abc'], OBJECT]],
  ['ends_with', 'a', [5, true, ['cba'], OBJECT]],
  ['contains', 'a', [5, true, OBJECT, [OBJECT], [1, true], [['a']], [null]]],
  ['contains', 7, ['7', OBJECT, ['x', OBJECT], [true]]],
  ['contains', true, ['true', ['true'], [1]]],
];

const factsFor = (x: JsonValue) => factsOf(request({ args: { x } }), START, {});
const ruleSet = (when: Condition, effect: 'allow' | 'deny' | 'confirm' | 'escalate' | 'step_up', withAllow: boolean): RuleSet =>
  ({ schema: 1, version: 'v1', rules: [...(withAllow ? [{ id: 'everything', when: { field: 'action.id', op: 'exists', value: true }, effect: 'allow' }] : []), { id: 'typed', when, effect }] } as RuleSet);

test('a fact of the wrong type is unknown for every operator', () => {
  for (const [op, operand, facts] of WRONG) {
    for (const fact of facts) assert.equal(evaluateCondition(cmp(op, operand), factsFor(fact)), undefined, `${op} ${JSON.stringify(operand)} against ${JSON.stringify(fact)}`);
  }
});

test('so a restricting rule on it applies, beside a rule that allows everything', () => {
  for (const [op, operand, facts] of WRONG) {
    for (const effect of ['deny', 'confirm', 'escalate', 'step_up'] as const) {
      const loaded = loadRuleSet(ruleSet(cmp(op, operand), effect, true));
      for (const fact of facts) {
        const outcome = evaluateRules(loaded, request({ args: { x: fact } }), START);
        assert.deepEqual([outcome.effect, outcome.reasons[0].code, outcome.reasons[0].ruleId], [effect, 'rule_unevaluable', 'typed'], `${effect} when ${op} ${JSON.stringify(operand)} against ${JSON.stringify(fact)}`);
      }
    }
  }
});

test('and an allow rule on it does not apply', () => {
  for (const [op, operand, facts] of WRONG) {
    const loaded = loadRuleSet(ruleSet(cmp(op, operand), 'allow', false));
    for (const fact of facts) {
      const outcome = evaluateRules(loaded, request({ args: { x: fact } }), START);
      assert.deepEqual([outcome.effect, outcome.reasons[0].code], ['deny', 'no_rule_matched'], `allow when ${op} ${JSON.stringify(operand)} against ${JSON.stringify(fact)}`);
    }
  }
});

test('numbers have one text form; in that form a text and a number are the same value', () => {
  const same: [JsonValue, JsonValue][] = [[5, '5'], [5, '5.0'], [5, 5.0], ['100', '100.0'], ['100', 100], [1000, '1000.000'], ['-0.50', -0.5], ['0', '-0']];
  for (const [operand, fact] of same) assert.equal(evaluateCondition(cmp('eq', operand), factsFor(fact)), true, `${JSON.stringify(operand)} = ${JSON.stringify(fact)}`);
  const different: [JsonValue, JsonValue][] = [[5, '6'], ['100', '100.01'], [5, 5.5], ['gold', 'silver'], ['gold', 'Gold'], ['gold', '5'], [true, false]];
  for (const [operand, fact] of different) assert.equal(evaluateCondition(cmp('eq', operand), factsFor(fact)), false, `${JSON.stringify(operand)} ≠ ${JSON.stringify(fact)}`);
  assert.equal(evaluateCondition(cmp('contains', 'a'), factsFor(['b', 'a'])), true);
  assert.equal(evaluateCondition(cmp('contains', 'a'), factsFor(['b', 'c'])), false);
  assert.equal(evaluateCondition(cmp('contains', 'a'), factsFor(['b', 5, 'a'])), true, 'a member that equals decides, whatever else is in the list');
  assert.equal(evaluateCondition(cmp('contains', 'a'), factsFor([])), false);
});

test('one decision stays small: lists and texts in a request beyond the bounds are not searched', () => {
  assert.equal(evaluateCondition(cmp('contains', 7), factsFor(Array.from({ length: 65 }, (_, i) => i))), undefined);
  assert.equal(evaluateCondition(cmp('contains', 7), factsFor(Array.from({ length: 64 }, (_, i) => i))), true);
  assert.equal(evaluateCondition(cmp('contains', 'a'), factsFor('a'.repeat(4097))), undefined);
  assert.equal(evaluateCondition(cmp('starts_with', 'a'), factsFor('a'.repeat(4097))), undefined);
});

test('a rule set is bounded in what it can make a decision compare, and in size', () => {
  const list = Array.from({ length: 256 }, (_, i) => `${i}.5`);
  const heavy = (rules: number, perRule: number): RuleSet => ({ schema: 1, version: 'v1', rules: Array.from({ length: rules }, (_, i) => ({ id: `r${i}`, when: { any: Array.from({ length: perRule }, () => cmp('in', list)) }, effect: 'deny' })) } as RuleSet);
  assert.throws(() => loadRuleSet(heavy(78, 63)), { code: 'validation_failed' }, 'the rule set of the review, 1.2 million values');
  assert.throws(() => loadRuleSet(heavy(2, 40)), { code: 'validation_failed' }, 'more than 20000 listed values');
  assert.ok(loadRuleSet(heavy(2, 39)));
  const long: RuleSet = { schema: 1, version: 'v1', rules: Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, description: 'x'.repeat(1000), when: cmp('eq', 1), effect: 'deny' as const })) };
  assert.throws(() => loadRuleSet(long), { code: 'validation_failed' }, 'more than 262144 characters');
});

test('a request that would need more work than one decision may take is refused, not evaluated', () => {
  // 4500 comparisons, each searching a list of 64 in the request: 288000 values, above the budget of 100000.
  const rules = Array.from({ length: 90 }, (_, i) => ({ id: `r${i}`, when: { any: Array.from({ length: 50 }, () => cmp('contains', 'zz')) }, effect: 'deny' as const }));
  const loaded = loadRuleSet({ schema: 1, version: 'v1', rules } as RuleSet);
  assert.throws(() => evaluateRules(loaded, request({ args: { x: Array.from({ length: 64 }, (_, i) => `v${i}`) } }), START), RangeError);
  assert.equal(evaluateRules(loaded, request({ args: { x: ['a'] } }), START).effect, 'deny');
});

test('a text in a request beyond the bound is compared by no operator: unknown, under both effects', () => {
  const long = 'a'.repeat(100_000);
  const within = 'a'.repeat(4096);
  const operators: [string, JsonValue][] = [['eq', 'b'], ['neq', 'b'], ['in', ['b', 'c']], ['not_in', ['b', 'c']], ['gt', '5'], ['gte', 5], ['lt', 5], ['lte', '5'], ['between', [1, 10]], ['starts_with', 'a'], ['ends_with', 'a'], ['contains', 'a']];
  for (const [op, operand] of operators) {
    assert.equal(evaluateCondition(cmp(op, operand), factsFor(long)), undefined, `${op} against 100000 characters`);
    assert.equal(evaluateRules(loadRuleSet(ruleSet(cmp(op, operand), 'allow', false)), request({ args: { x: long } }), START).effect, 'deny', `allow when ${op}: does not apply`);
    assert.equal(evaluateRules(loadRuleSet(ruleSet(cmp(op, operand), 'deny', true)), request({ args: { x: long } }), START).effect, 'deny', `deny when ${op}: applies`);
  }
  assert.equal(evaluateCondition(cmp('neq', 'b'), factsFor(within)), true, 'a text of 4096 characters is still compared');
  assert.equal(evaluateCondition(cmp('eq', within), factsFor(within)), true);
  assert.equal(evaluateCondition(cmp('exists', true), factsFor(long)), true, 'that it is there can still be said');
});
