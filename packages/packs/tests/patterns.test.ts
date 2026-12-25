/**
 * Patterns are run on what customers write. A pattern that is taken must be quick on every text,
 * and that is tried here: named shapes that are slow, and patterns made from a grammar.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFiles, patternProblem, readOverlay } from '../src/index.js';
import { PATTERN_TEXT_CHARS, patternCost } from '../src/patterns.js';
import { HOOKS, codeOf, filesOf, samplePack } from './helpers.js';

/** Far above what a pattern that is taken needs, and far below what a customer would notice. */
const BUDGET_MS = 1000;
/** Growing, so that a pattern whose time explodes is caught while it is still seconds. */
const LENGTHS = [12, 16, 20, 22, 24, 26, 28, 30, 34, 40, 60, 100, 300, 1000, PATTERN_TEXT_CHARS];

/** The longest a pattern takes on texts that nearly match it, or the first time that is over the budget. */
function slowest(source: string, units: readonly string[]): number {
  const compiled = new RegExp(source, 'iu');
  let worst = 0;
  for (const length of LENGTHS) {
    for (const unit of units) {
      const text = `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 1)}!`;
      const start = performance.now();
      compiled.test(text);
      worst = Math.max(worst, performance.now() - start);
      if (worst > BUDGET_MS) return worst;
    }
  }
  return worst;
}

const SLOW = [
  // A repetition in a repetition, whatever the numbers
  '(a+){2,60}b', '(a*){1,60}b', '(a+){20}b', '(?:a+){10}b', '(.*a){20}', '(a+)+', '(a+)+?b', '((a+))+', '((a{1,9}){1,9}){1,9}', '(a{1,30}){1,30}', '(a?){50}', '(.{0,1}){100}b', '(\\w+\\s?){30}x', '((a{100}){100}){100}',
  // Branches that overlap, repeated
  '(a|a)*', '(a|ab)*c', '(\\w|\\d)+x', '(a|a)'.repeat(20), '(?:[ab]|[bc]|b){8}x', '(a|b|)+c',
  // Repetitions side by side
  '\\w*\\d*\\w*x', '.*.*.*x', '.*x.*', 'a+a+b', '.{0,90}.{0,90}b', `${'a?'.repeat(30)}${'a'.repeat(30)}`, '.{0,40}a{0,40}.{0,40}b', 'a{0,60}a+b', 'a{1,2000}a{1,2000}b',
  // Written so that the repetition is easily overlooked
  '(\\u{61}+)+b', '(\\u{2}+)+', '(\\p{L}+)+1', '(\\x61+)+b', '([\\]a]+)+b', '([(a]+)+b', '(\\(+)+b', '(a{1,})+b', '(?:a{0,}){9}b',
];
const REFUSED = ['', '(', '(?=a)', '(?!a)b', '(?<!a)b', '(?<=a)b', '(?<n>a)', '(?i:a)', '(a)\\1', '\\k<n>', 'x'.repeat(201)];
const FINE = ['\\border(s)?\\b', 'how much .{0,40}(rate|price)', '^a(?:b|c)?$', '[a-z()+]{2,20}', '\\d+', '\\w+@', 'تحويل', '(ab){2,3}', '(ab)+', '(a|ab){2,9}', 'x?y?z?', '\\p{L}{2,20}', '\\u{61}+', 'a{1,500}'];

test('slow shapes and shapes that cannot be judged are not taken; ordinary ones are', () => {
  for (const source of [...SLOW, ...REFUSED]) assert.notEqual(patternProblem(source), undefined, source);
  for (const source of FINE) assert.equal(patternProblem(source), undefined, source);
});

test('ordinary patterns that are taken are quick on a text that nearly matches', () => {
  for (const source of FINE) assert.ok(slowest(source, ['a', 'ab', 'order ', 'how much ']) < BUDGET_MS, source);
});

/** The same numbers every time. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
    return ((state ^ (state >>> 13)) >>> 0) % sides;
  };
}

/** A pattern over a small alphabet, in which everything overlaps with everything. */
function grow(roll: (sides: number) => number, depth: number): string {
  const pick = (from: readonly string[]): string => from[roll(from.length)] as string;
  const atom = (): string => (depth > 0 && roll(3) === 0 ? `(${pick(['', '?:'])}${grow(roll, depth - 1)}${roll(3) === 0 ? `|${grow(roll, depth - 1)}` : ''})` : pick(['a', 'b', '.', '\\w', '[ab]', '[^!]', 'ab', '\\u{61}', '\\p{L}', '\\b', '\\s']));
  const repeat = (): string => (roll(2) === 0 ? '' : `${pick(['*', '+', '?', '{2}', '{0,3}', '{1,9}', '{2,}', '{0,40}', '{20}', '{1,100}'])}${roll(4) === 0 ? '?' : ''}`);
  return Array.from({ length: 1 + roll(4) }, () => `${atom()}${repeat()}`).join('');
}

test('no pattern from a grammar is taken and slow', () => {
  const roll = dice(20261225);
  const taken = new Map<string, number>();
  for (let made = 0; made < 20_000; made += 1) {
    const source = `${grow(roll, 3)}${roll(2) === 0 ? 'x' : ''}`;
    if (patternProblem(source) === undefined) taken.set(source, patternCost(source));
  }
  // The costliest, where the limit is close, and some of the others.
  const sorted = [...taken].sort((left, right) => right[1] - left[1]).map(([source]) => source);
  const tried = [...sorted.slice(0, 250), ...sorted.slice(250).filter((_, index) => index % 40 === 0)];
  assert.ok(sorted.length > 1000 && tried.filter((source) => /\).?[*+{]/.test(source)).length > 25, `${sorted.length} taken`);
  for (const source of tried) {
    const ms = slowest(source, ['a', 'ab', 'aab ', 'b']);
    assert.ok(ms < BUDGET_MS, `${source} took ${Math.round(ms)} ms`);
  }
});

test('all patterns of a pack together have a limit, and an overlay cannot use slow ones', () => {
  const tree = samplePack();
  tree['agents/orders.json'].routing.patterns = Array.from({ length: 30 }, (_, index) => `.{0,50}.{0,50}x${index % 10}`);
  assert.throws(() => checkFiles(filesOf(tree), HOOKS), codeOf('validation_failed', /patterns: .*together/));
  const overlay = (rest: object) => () => readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest });
  for (const slow of ['(a+){2,60}b', '(a*){1,60}b', '(a+){20}b', '(?:a+){10}b', '(.*a){20}']) {
    assert.throws(overlay({ agents: { orders: { addPatterns: [slow] } } }), codeOf('validation_failed', /can take too long/));
    assert.throws(overlay({ routing: [{ id: 'r', reason: 'x', all: [slow], agent: 'orders' }] }), codeOf('validation_failed', /can take too long/));
    assert.throws(overlay({ actions: { change: { 'orders.track': { slots: { order: { pattern: slow } } } } } }), codeOf('validation_failed', /can take too long/));
  }
});
