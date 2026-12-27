/** The verdict on a pack: what makes it fail, whatever the rest of its sets reached. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { behind, packOutcomeOf, setOutcomeOf, shortfallOf, type CaseResult, type EvalSet, type SetOutcome, type SetResult } from '../src/index.js';

const PACK = { id: 'demo', version: '1.0.0', digest: 'sha-256:x' };
/** Serves no language: the rule about languages has a test of its own. */
const UNDER = { pack: PACK, locales: [] };
const one = (id: string, passed: boolean, locale = 'en', more: Partial<CaseResult> = {}): CaseResult => ({ id, passed, optional: false, locale, decidedBy: 'model', detail: passed ? '' : 'went nowhere', ...more });
const set: EvalSet = { id: 'a-set', kind: 'routing', threshold: 0.75, cases: [] };
function resultOf(results: readonly CaseResult[]): SetResult {
  const counted = results.filter(({ optional }) => !optional);
  const passed = counted.filter((result) => result.passed).length;
  return { id: 'a-set', kind: 'routing', total: counted.length, passed, comparable: { passed, total: counted.length }, byRules: counted.filter(({ decidedBy }) => decidedBy === 'rules').length, byModel: counted.filter(({ decidedBy }) => decidedBy === 'model').length, results };
}
const many = (count: number, passed: number, locale = 'en'): CaseResult[] => Array.from({ length: count }, (_, index) => one(`${locale}-${index}`, index < passed, locale));
const outcome = (...results: CaseResult[]): SetOutcome => setOutcomeOf(set, resultOf(results));

test('one language does not stand in for another: the threshold holds for each by itself', () => {
  const result = resultOf([...many(20, 20), ...many(2, 0, 'ar'), ...many(2, 1, 'ar-EG').map((found) => ({ ...found, id: `x-${found.id}` }))]);
  assert.ok(result.passed / result.total >= set.threshold, 'taken together it would pass');
  assert.equal(shortfallOf(set, result), '1 of 4 in the language ar is below the threshold of 0.75');
  assert.deepEqual(setOutcomeOf(set, result).languages, { en: { passed: 20, total: 20 }, ar: { passed: 1, total: 4 } });
});

test('a set in which nothing counts has shown nothing', () => {
  assert.equal(shortfallOf(set, resultOf([one('a', true, 'en', { optional: true })])), 'no case of the set counts');
});

test('every failed case is named, with why', () => {
  const { failed, passed, total, shortfall } = outcome(one('a', true), one('b', false), one('c', false, 'en', { optional: true, detail: 'x'.repeat(1000) }));
  assert.deepEqual(failed.map(({ id, optional }) => [id, optional]), [['b', false], ['c', true]]);
  assert.equal(failed[0]?.detail, 'went nowhere');
  assert.equal(failed[1]?.detail.length, 300);
  assert.deepEqual([passed, total], [1, 2]);
  assert.match(shortfall ?? '', /1 of 2 is below/);
});

test('a pack passes when every set does and the model took part', () => {
  const good = outcome(...many(4, 4));
  assert.deepEqual(packOutcomeOf(UNDER, [good]), { pack: PACK, passed: true, problems: [], sets: [good] });
  assert.deepEqual(packOutcomeOf(UNDER, [good, outcome(...many(4, 1))]).problems, ['a-set: 1 of 4 is below the threshold of 0.75']);
  assert.deepEqual(packOutcomeOf(UNDER, []).problems, ['the pack has no evaluation set']);
  const byRules = outcome(one('a', true, 'en', { decidedBy: 'rules' }));
  assert.deepEqual(packOutcomeOf(UNDER, [byRules]).problems, ['the model took part in no case']);
});

test('a model that reaches the thresholds and is behind the one in service does not pass', () => {
  const [now, same, worse] = [outcome(...many(20, 20)), outcome(...many(20, 20)), outcome(...many(20, 18))];
  assert.equal(packOutcomeOf(UNDER, [worse]).passed, true);
  assert.equal(packOutcomeOf(UNDER, [same], [now]).passed, true);
  assert.deepEqual(packOutcomeOf(UNDER, [worse], [now]).problems, ['a-set: 18 of 20 in the language en, where the model in service has 20']);
  // Of many cases one may go either way, of few none.
  assert.deepEqual(behind([outcome(...many(60, 58))], [outcome(...many(60, 60))]), []);
  assert.equal(behind([outcome(...many(60, 57))], [outcome(...many(60, 60))]).length, 1);
  assert.deepEqual(behind([], [now]), ['a-set: was not run']);
  assert.deepEqual(behind([outcome(...many(5, 5))], [now]), ['a-set: was not run on the same cases']);
});

test('each language a pack serves needs enough cases that only a model settles', () => {
  const verdict = (locales: readonly string[], threshold: number, needsModel: boolean, ...results: CaseResult[]) => packOutcomeOf({ pack: PACK, locales }, [setOutcomeOf({ ...set, threshold, ...(needsModel ? { needsModel: true as const } : {}) }, resultOf(results))]).problems;
  const both = [...many(8, 8), ...many(8, 8, 'ar')];
  assert.deepEqual(verdict(['en', 'ar-AE'], 0.5, true, ...both), []);
  const missing = [/no set shows whether the model reads the language ar/];
  const matches = (problems: readonly string[], wanted: readonly RegExp[]): void => { assert.equal(problems.length, wanted.length, problems.join('; ')); wanted.forEach((one, index) => assert.match(problems[index] ?? '', one)); };
  matches(verdict(['en', 'ar'], 0.5, true, ...many(8, 8)), missing);
  matches(verdict(['en', 'ar'], 0.5, true, ...many(8, 8), ...many(7, 7, 'ar')), missing);
  matches(verdict(['en', 'ar'], 0.5, true, ...many(8, 8), ...many(8, 8, 'ar').map((one) => ({ ...one, optional: true }))), missing);
  // A threshold that a model which reads nothing reaches, or a set that does not say it is one for the model, shows nothing.
  matches(verdict(['ar'], 0.1, true, ...both), missing);
  matches(verdict(['ar'], 0.5, false, ...both), missing);
});

test('a set that only a model may settle fails when something else settled a case that counts', () => {
  const mine: EvalSet = { ...set, needsModel: true };
  assert.match(setOutcomeOf(mine, resultOf([...many(4, 4), one('by-rule', true, 'en', { decidedBy: 'rules' })])).shortfall ?? '', /no part in by-rule,/);
  assert.equal(setOutcomeOf(mine, resultOf([...many(4, 4), one('by-rule', true, 'en', { decidedBy: 'rules', optional: true })])).shortfall, undefined);
});
