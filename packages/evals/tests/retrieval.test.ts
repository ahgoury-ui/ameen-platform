/** Retrieval is judged by what a customer would be told. The documents here answer as each test says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type RetrievalQuery, type RetrievedPassage } from '@ameen/kernel';
import { runRetrievalSet, shortfallOf, type EvalSet, type RetrievalCase } from '../src/index.js';

const passage = (sourceId: string, text: string, score: number): RetrievedPassage => ({ text, score, citation: { sourceId } }) as RetrievedPassage;
const FOUND: Readonly<Record<string, readonly RetrievedPassage[]>> = {
  right: [passage('fees', 'It costs five.', 0.9), passage('hours', 'Nine to five.', 0.6)],
  unsure: [passage('fees', 'It costs five.', 0.4)],
  second: [passage('hours', 'Nine to five.', 0.8), passage('fees', 'It costs five.', 0.7)],
  'other passage': [passage('fees', 'Paid in cash.', 0.8)],
};
const cases: RetrievalCase[] = [
  { id: 'right', query: 'right', finds: { source: 'fees', contains: 'five' }, tags: ['a'] },
  { id: 'unsure', query: 'unsure', finds: { source: 'fees', contains: 'five' }, tags: ['a'] },
  { id: 'second', query: 'second', finds: { source: 'fees', contains: 'five' }, locale: 'ar' },
  { id: 'other', query: 'other passage', finds: { source: 'fees', contains: 'five' } },
  { id: 'nothing', query: 'none', nothing: true, tags: ['b'] },
  { id: 'nothing-unsure', query: 'unsure', nothing: true },
  { id: 'nothing-told', query: 'right', nothing: true },
];
const set = (list: readonly RetrievalCase[], threshold = 0.1): EvalSet => ({ id: 'a-set', kind: 'retrieval', threshold, cases: list });

test('a question passes when the best passage is the right one and sure enough, or when nothing is told and there is nothing', async () => {
  const asked: RetrievalQuery[] = [];
  const deps = { scope: tenantScope('demo-shop'), locale: 'en', enough: 0.5, knowledge: { retrieve: async (_scope: unknown, query: RetrievalQuery) => (asked.push(query), FOUND[query.text] ?? []) } };
  const result = await runRetrievalSet(deps, set(cases));
  assert.deepEqual(result.results.filter(({ passed }) => passed).map(({ id }) => id), ['right', 'nothing', 'nothing-unsure']);
  assert.deepEqual([result.told, result.near, result.byTag], [{ right: 1, wrong: 3, nothing: 1 }, { found: 3, total: 4 }, { a: { passed: 1, total: 2 }, b: { passed: 1, total: 1 } }]);
  assert.deepEqual([asked[0]?.locale, asked[2]?.locale, asked[0]?.accessLabels], ['en', 'ar', []]);
  assert.match(shortfallOf(set(cases), result) ?? '', /3 questions would be answered from a wrong passage/);
  const good = cases.filter(({ id }) => ['right', 'unsure', 'nothing'].includes(id));
  assert.equal(shortfallOf(set(good), await runRetrievalSet(deps, set(good))), undefined);
  assert.match(shortfallOf(set(good, 0.9), await runRetrievalSet(deps, set(good, 0.9))) ?? '', /below the threshold/);
});

test('a wrong passage fails the set also where the case is optional', async () => {
  const deps = { scope: tenantScope('demo-shop'), locale: 'en', enough: 0.5, knowledge: { retrieve: async (_scope: unknown, query: RetrievalQuery) => FOUND[query.text] ?? [] } };
  const list: RetrievalCase[] = [{ id: 'right', query: 'right', finds: { source: 'fees', contains: 'five' } }, { id: 'told', query: 'right', nothing: true, optional: true }, { id: 'silent', query: 'unsure', finds: { source: 'fees', contains: 'five' }, optional: true }];
  const result = await runRetrievalSet(deps, set(list));
  assert.deepEqual([result.total, result.passed, result.told], [1, 1, { right: 1, wrong: 1, nothing: 0 }]);
  assert.match(shortfallOf(set(list), result) ?? '', /1 questions would be answered from a wrong passage/);
});
