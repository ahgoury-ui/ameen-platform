/** What the editor of rules offers against what the policy module takes: every field, every operator, and a value for each pair that the server finds right. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POLICY_EFFECTS } from '@ameen/kernel';
import { checkRuleSet } from '@ameen/policy';
import { EFFECTS, FIELDS, NEW_LIMIT, NEW_RULE, OPERATORS, VALUES, asked, kindOf, operatorsOf, takesList, valueOf, withEffect, withKind } from '../../apps/console/src/rules.js';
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
