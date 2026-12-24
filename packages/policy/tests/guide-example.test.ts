/** The rule set printed in docs/guides/policy.md is a valid one: the guide must not teach something the loader refuses. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkRuleSet } from '../src/index.js';

test('the example rule set in the policy guide loads without an issue', () => {
  const guide = readFileSync(new URL('../../../docs/guides/policy.md', import.meta.url), 'utf8');
  const example = /```json\n([\s\S]*?)\n```/.exec(guide)?.[1];
  assert.ok(example, 'the guide has a JSON example');
  assert.deepEqual(checkRuleSet(JSON.parse(example)), []);
});
