/** What the editor of rules offers against what the policy module takes: every field, every operator, and a value for each pair that the server finds right. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POLICY_EFFECTS } from '@ameen/kernel';
import { checkRuleSet } from '@ameen/policy';
import { EFFECTS, FIELDS, NEW_LIMIT, NEW_RULE, OPERATORS, VALUES, asked, kindOf, operatorsOf, takesList, valueOf, withEffect, withKind } from '../../apps/console/src/rules.js';
import type { Json, Row } from '../../apps/console/src/definition.js';
import { contentOf, writtenOf } from '../../apps/console/src/ui/rules/work.js';
import { OPERATORS as TAKEN } from '../../packages/policy/src/rules/types.js';
import { ORDERED_VALUES, fieldKind } from '../../packages/policy/src/rules/fields.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './server-helpers.js';

const SAMPLES: Readonly<Record<string, string>> = { text: 'a', boolean: 'true', number: '3', decimal: '3.50', date: '2026-12-24', clock: '08:00', auth_level: 'identified', risk_tier: 'high', autonomy: 'L2', dynamic: '3.50' };
const setOf = (rule: object, limits: readonly object[] = []): object => ({ schema: 1, version: 'v', timeZone: 'Asia/Dubai', rules: [rule], ...(limits.length === 0 ? {} : { limits }) });

test('the editor knows the fields, the operators, the values and the effects of the policy module, and no others', () => {
  const source = readFileSync(join(ROOT, 'packages/policy/src/rules/fields.ts'), 'utf8');
  const fixed = [.../^  '([A-Za-z.]+)': '[a-z_]+',$/gm[Symbol.matchAll](source)].map(([, name]) => String(name));
  assert.ok(fixed.length > 20);
  assert.deepEqual(Object.keys(FIELDS).sort(), fixed.sort());
  for (const [field, kind] of Object.entries(FIELDS)) assert.equal(kind, fieldKind(field), field);
  assert.deepEqual([...OPERATORS].sort(), [...TAKEN].sort());
  assert.deepEqual(VALUES, ORDERED_VALUES);
  assert.deepEqual([...EFFECTS].sort(), [...POLICY_EFFECTS].sort());
});

test('every operator that is offered for a field is one the server takes for it, and none is left out', () => {
  for (const field of [...Object.keys(FIELDS), 'args.total']) {
    for (const op of OPERATORS) {
      const typed = op === 'exists' ? 'true' : op === 'time_between' || op === 'between' ? `${SAMPLES[kindOf(field)]}\n${field === 'time.clock' ? '09:00' : SAMPLES[kindOf(field)]}` : takesList(op) ? `${SAMPLES[kindOf(field)]}` : (SAMPLES[kindOf(field)] as string);
      const when = { ...asked({ field, op, value: '' }, {}), op, value: valueOf(field, op, typed) };
      const issues = checkRuleSet(setOf({ ...NEW_RULE, id: 'x', when }));
      const offered = operatorsOf(kindOf(field)).includes(op);
      // A text that is searched in a list of the action is a text, whatever else a detail may be.
      assert.equal(issues.length === 0, offered, `${field} ${op}: ${JSON.stringify(issues)}`);
    }
  }
});

test('a rule with each effect and a limit of each kind, as the editor makes them, are right once they have a name', () => {
  const when = { field: 'action.id', op: 'eq', value: 'a' };
  for (const effect of EFFECTS) assert.deepEqual(checkRuleSet(setOf(withEffect({ ...NEW_RULE, id: 'x', when, queue: 'q', requiredAuthLevel: 'step_up', confirmation: { dualControl: true } }, effect))), [], effect);
  for (const kind of ['velocity', 'ceiling']) assert.deepEqual(checkRuleSet(setOf({ ...NEW_RULE, id: 'x', when }, [withKind({ ...NEW_LIMIT, id: 'y', actions: ['*'] }, kind)])), [], kind);
});

/** Numbers by chance that are the same each time. */
function chance(seed: number): (below: number) => number {
  let state = seed * 7919 + 17;
  return (below) => (((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % below);
}
type Roll = ReturnType<typeof chance>;
const pick = <T>(roll: Roll, from: readonly T[]): T => from[roll(from.length)] as T;
const some = <T>(roll: Roll, most: number, make: (index: number) => T): T[] => Array.from({ length: 1 + roll(most) }, (_, index) => make(index));

/** Texts that an editor may take for something else. */
const TEXTS = ['', ' ', 'none', 'true', 'false', '12', '007', '1.50', ' led by a space', 'two\nlines', '\n', 'محمد', '"', '\\', 'x'.repeat(300)];
const OF_KIND: Readonly<Record<string, readonly Json[]>> = { text: TEXTS, boolean: [true, false], number: [0, 7, 23], decimal: ['0', '12.50', 12], date: ['2026-01-02', '2026-12-31'], dynamic: [...TEXTS, true, false, 12, '12'], ...VALUES };

function conditionByChance(roll: Roll, depth = 0): Row {
  const shape = depth > 3 ? 9 : roll(10);
  if (shape < 2) return { [shape === 0 ? 'all' : 'any']: some(roll, 3, () => conditionByChance(roll, depth + 1)) };
  if (shape === 2) return { not: conditionByChance(roll, depth + 1) };
  const field = pick(roll, [...Object.keys(FIELDS), 'args.note', 'args.a.b', 'context.mandate']);
  const kind = kindOf(field);
  const op = pick(roll, operatorsOf(kind));
  const values = OF_KIND[kind] ?? [];
  if (op === 'time_between') return { field, op, value: ['22:00', '06:00'] };
  if (op === 'exists') return { field, op, value: roll(2) === 0 };
  if (op === 'in' || op === 'not_in') return { field, op, value: some(roll, 6, () => pick(roll, values)) };
  if (op === 'between') return { field, op, value: kind === 'dynamic' || kind === 'decimal' ? ['1', 2] : [values[0] as Json, values.at(-1) as Json] };
  if (['starts_with', 'ends_with', 'contains'].includes(op)) return { field, op, value: pick(roll, TEXTS.filter((one) => one !== '')) };
  if (['gt', 'gte', 'lt', 'lte'].includes(op) && kind === 'dynamic') return { field, op, value: pick(roll, ['1.50', 12]) };
  return { field, op, value: pick(roll, values) };
}

const perhaps = (roll: Roll, member: Row): Row => (roll(2) === 0 ? member : {});
function ruleSetByChance(roll: Roll): Row {
  const rules = some(roll, 5, (index): Row => {
    const effect = pick(roll, EFFECTS);
    return {
      id: `r${index}`, when: conditionByChance(roll), effect, ...perhaps(roll, { description: pick(roll, [' ', 'x', 'two\nlines']) }), ...perhaps(roll, { reason: { code: 'c', ...perhaps(roll, { message: ' ' }) } }),
      ...(effect === 'confirm' ? perhaps(roll, { confirmation: { ...perhaps(roll, { dualControl: roll(2) === 0 }), ...perhaps(roll, { expiresInMs: 5000 }), ...perhaps(roll, { prompt: { en: '', ar: 'x' } }) } }) : {}),
      ...(effect === 'step_up' ? perhaps(roll, { requiredAuthLevel: 'identified' }) : {}), ...(effect === 'escalate' ? perhaps(roll, { queue: 'q' }) : {}),
    };
  });
  const limits = Array.from({ length: roll(4) }, (_, index): Row => ({
    id: `l${index}`, actions: some(roll, 3, () => pick(roll, ['*', 'orders.*', 'a.b'])), ...perhaps(roll, { currency: 'SAR' }), ...perhaps(roll, { effect: pick(roll, ['deny', 'escalate']) }),
    ...(roll(2) === 0 ? { kind: 'ceiling', max: '5.00' } : { kind: 'velocity', per: 'tenant', windowSeconds: 60, maxCount: 2, ...perhaps(roll, { maxTotal: '10' }) }),
  }));
  return { schema: 1, version: 'v', timeZone: 'Asia/Dubai', ...perhaps(roll, { description: ' ' }), ...perhaps(roll, { defaultEffect: 'escalate' }), ...perhaps(roll, { amount: { field: 'args.total', ...perhaps(roll, { currencyField: 'args.unit' }) } }), rules, ...(limits.length > 0 || roll(2) === 0 ? { limits } : {}) };
}

test('whatever the format allows: a rule set that is opened in rows is stored as it was, and a change to one rule changes no other', () => {
  let empties = 0;
  for (let seed = 1; seed <= 400; seed += 1) {
    const roll = chance(seed);
    const content = ruleSetByChance(roll);
    assert.deepEqual(checkRuleSet(content), [], `seed ${seed}`);
    if (JSON.stringify(content['rules']).includes('""')) empties += 1;
    const written = writtenOf(content);
    assert.deepStrictEqual(contentOf(written), content, `seed ${seed}`);
    // From rows to JSON and back is no change either.
    assert.deepStrictEqual(contentOf(writtenOf(JSON.parse(JSON.stringify(contentOf(written), null, 2)) as Row)), content, `seed ${seed}`);
    const touched = roll(written.rules.length);
    const next = { ...written, rules: written.rules.map((one, index) => (index === touched ? { ...one, row: { ...withEffect(one.row, 'deny'), when: asked({ field: 'args.note', op: 'eq', value: '' }, { op: 'in' }) } } : one)) };
    const others = (from: Row): Row => ({ ...from, rules: (from['rules'] as readonly Json[]).filter((_, index) => index !== touched) });
    assert.deepStrictEqual(others(contentOf(next)), others(content), `seed ${seed}, rule ${touched}`);
  }
  assert.ok(empties > 50, String(empties));
});
