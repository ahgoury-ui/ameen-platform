/**
 * Patterns are run on what customers write, in every script. Tried here: that the engine never
 * does more than what is worked out for a pattern, that what is taken is quick on texts made to
 * be slow, alone and all together, and that refusing takes no time either.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOverlay, checkFiles, createPackRegistry, patternProblem, readOverlay, type LoadedPack } from '../src/index.js';
import { PATTERN_TEXT_CHARS, patternCost } from '../src/pattern-cost.js';
import { judgePattern, MAX_OVERLAY_COST, MAX_PACKS_COST, MAX_PATTERN_COST } from '../src/patterns.js';
import { arabicPattern, tenantScope } from '@ameen/kernel';
import { HOOKS, codeOf, filesOf, loadTree, samplePack } from './helpers.js';

const MS = 1_000_000;
/** Letters of several scripts, a character of two units, half of one, a combining mark, and letters with unusual capitals. */
const UNITS = ['a', 'ab', 'ك', '漢', 'σ', 'ж', '😀', 'e\u0301', '\ud83d', 'ſK', 'aك漢😀', 'ab ', '1'];
const fill = (unit: string): string => `${unit.repeat(Math.ceil(PATTERN_TEXT_CHARS / unit.length)).slice(0, PATTERN_TEXT_CHARS - 1)}!`;
const TEXTS = UNITS.map(fill);

const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};
/** The shorter of two runs: a pause of the machine is not the pattern's. */
const quicker = (run: () => void): number => Math.min(timed(run), timed(run));
/** How much slower than the machine of decision 0033 this one is now. */
function slowness(): number {
  const known = fill('a');
  return Math.max(1, Math.min(...[1, 2, 3].map(() => timed(() => void new RegExp('a{0,30}a{0,30}!!', 'iu').test(known)))) / 12.5);
}
/** For a machine that does other things at the same time. */
const MARGIN = 3;

/** The longest all of these need for one text, each made ready anew. */
const slowest = (sources: readonly string[], texts: readonly string[]): number => Math.max(...texts.map((text) => quicker(() => sources.forEach((source) => new RegExp(source, 'iu').test(text)))));

/** Classes that name nearly everything, or letters whose capitals are scattered, in other words than `.` and `[^x]`. */
const SPANS = ['[\\0-\\u{10FFFF}]', '[\\u{80}-\\u{10FFFF}]', '[\\0-\\x7f\\u0080-\\u{10FFFF}]', '[Ā-\\uffff]', '[\\u0100-\\u2fff]', '[\\u0300-\\u2fff]', '[\\u0250-\\u02af]', '[a\\ud83d]'];
const SLOW = [
  // A repetition in a repetition, whatever the numbers
  '(a+){2,60}b', '(a*){1,60}b', '(a+){20}b', '(?:a+){10}b', '(.*a){20}', '(a+)+', '(a+)+?b', '((a+))+', '((a{1,9}){1,9}){1,9}', '(a{1,30}){1,30}', '(a?){50}', '(.{0,1}){100}b', '(\\w+\\s?){30}x', '((a{100}){100}){100}',
  // Branches that overlap, repeated
  '(a|a)*', '(a|ab)*c', '(\\w|\\d)+x', '(a|a)'.repeat(20), '(?:[ab]|[bc]|b){8}x', '(a|b|)+c',
  // Repetitions side by side
  '\\w*\\d*\\w*x', '.*.*.*x', '.*x.*', 'a+a+b', '.{0,90}.{0,90}b', `${'a?'.repeat(30)}${'a'.repeat(30)}`, '.{0,40}a{0,40}.{0,40}b', 'a{0,60}a+b', 'a{1,2000}a{1,2000}b',
  // Quick in Latin letters and slow in others, or quick on one place and tried from every one
  '\\p{L}{0,77}\\p{L}{0,77}\\p{Lu}', '[\\p{L}\\p{N}\\p{M}]{0,77}[\\p{L}\\p{N}\\p{M}]{0,77}!', '.{0,77}.{0,77}b', '\\P{Lu}{0,77}\\P{Ll}{0,77}!', '.{0,20}.{0,20}b', '\\p{L}{0,8}\\p{L}{0,8}!', '\\p{L}+!', '\\d+', '\\w+@', '(ab)+', '\\u{61}+', 'a{1,500}',
  // Written as a class of nearly everything
  '[\\0-\\u{10FFFF}]{300}!', '[\\0-\\x7f\\u0080-\\u{10FFFF}]{0,200}!', `^${'[Ā-\\u{10FFFF}]'.repeat(12)}x`,
  // Quick to run, and seconds to make ready
  '\\p{L}'.repeat(8), '\\p{L}{3}qq', '(?:\\p{L}{3}){3}', '\\p{L}{2,3}q', '[\\p{L}\\p{N}\\p{M}]{3}qqqq', '.'.repeat(60),
  // Numbers that mean nothing
  'a{9999999}'.repeat(20), `(?:${'a{12499999}|'.repeat(15)}a)`, '(?:){99999999}', '^a{1001}$', '^(?:a{0}){99999999}', `^a{${'9'.repeat(190)}}`,
  // Written so that the repetition is easily overlooked
  '(\\u{61}+)+b', '(\\u{2}+)+', '(\\p{L}+)+1', '(\\x61+)+b', '([\\]a]+)+b', '([(a]+)+b', '(\\(+)+b', '(a{1,})+b', '(?:a{0,}){9}b',
];
const REFUSED = ['', '(', '(?=a)', '(?!a)b', '(?<!a)b', '(?<=a)b', '(?<n>a)', '(?i:a)', '(a)\\1', '\\k<n>', 'x'.repeat(201), 'a**', '[a', 'a{2,1}', ')', '\\', 'a{', '\\p{', '\\u{', '[\\'];
const FINE = ['\\border(s)?\\b', 'how much .{0,40}(rate|price)', '^a(?:b|c)?$', '[a-z()+]{2,20}', '\\d{1,9}', '^\\d+$', '^\\w+@', 'تحويل', '(ab){2,3}', '(a|ab){2,3}', 'x?y?z?', '^\\p{L}{1,40}$', '\\bto ([^\\d\\s][\\p{L} .]{1,40})$', '\\u{61}{1,9}', '^a{1,500}$', 'كم .{0,40}(سعر|رسوم)'];

test('slow shapes and shapes that cannot be judged are not taken; ordinary ones are', () => {
  for (const source of [...SLOW, ...REFUSED]) assert.notEqual(patternProblem(source), undefined, source);
  for (const source of FINE) assert.equal(patternProblem(source), undefined, source);
});

test('an Arabic pattern costs what it costs in the form it is run in, or as it is written where that is dearer', () => {
  const beginning = '\\bما ضاعت';
  assert.equal(judgePattern(beginning), patternCost(arabicPattern(beginning) ?? ''));
  assert.ok(patternCost(arabicPattern(beginning) ?? '') > patternCost(beginning), 'what `\\b` stands for is counted');
  assert.equal(judgePattern('ضيّعت'), patternCost('ضيّعت'));
  assert.notEqual(patternProblem(`\\bما ${'.{0,9}'.repeat(3)}ضاعت`), undefined);
});

test('the same pattern in other words costs the same', () => {
  for (const [one, other] of [['\\u{61}{1,9}', 'á{1,9}'], ['\\u0061', 'á'], ['\\ud83d\\ude00', '\\u{1f600}'], ['\\p{L}{1,2}', '\\p{Lu}{1,2}'], ['[a\\]{9}]', '[abc]'], ['ßa{0,9}x', 'ẞa{0,9}x']] as const) assert.equal(patternCost(one), patternCost(other), one);
  // The end that always matches is not tried again, and only the end.
  assert.ok(patternCost('a.{0,40}(?: ?b)?') < patternCost('a.{0,40}(?: ?b)?x') / 3);
  // Two letters that are one to the engine: `ß` and its capital, a letter and its other form at the end of a word, and an old `s`.
  for (const [one, other] of [['ß', 'ẞ'], ['σ', 'ς'], ['s', 'ſ'], ['k', '\u212a']] as const) {
    assert.match(one, new RegExp(`^${other}$`, 'iu'));
    assert.equal(patternCost(`${one}${other}.{0,9}x`), patternCost('\\w\\w.{0,9}x') , one);
  }
  // A range costs what it reaches over, however its ends are written.
  const [arabic, all, half] = ['[\\u0600-\\u06ff]', '[\\0-\\u{10FFFF}]', '[a\\ud83d]'].map((one) => patternCost(`${one}{0,20}x`)) as [number, number, number];
  assert.ok(arabic < half && half < all, `${arabic} ${half} ${all}`);
  for (const one of ['[!-\\u{10FFFF}]', '[\\x00-\\udbff\\udfff]', '[\\0-\\uDBFF\\uDFFF]', '[^Ā-\\uffff]', '[\\0-􏿿]', '[a\\-\\0-\\u{ffff}]']) assert.ok(patternCost(`${one}{0,20}x`) >= all, one);
  assert.equal(patternCost('[\\u{600}-ۿ]{0,20}x'), arabic);
  for (const one of SPANS.slice(0, -1)) assert.ok(patternCost(`${one}{0,20}x`) > patternCost('.{0,20}x') * 1.5, one);
  // An escape is one character and not the characters it is written with: they would say how often a word can begin.
  assert.ok(patternCost('\\x61\\x61\\x61.{0,40}x') > patternCost('abc.{0,40}x'));
});

/** The same numbers every time. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
    return ((state ^ (state >>> 13)) >>> 0) % sides;
  };
}

/** Goes on with what follows from a place of the text, and says whether that matched. */
type Next = (at: number) => boolean;
/** A part of a pattern as it is written, how a plain backtracking engine runs it, and a text it matches. */
interface Grown {
  readonly source: string;
  run(text: string, at: number, next: Next, steps: { count: number }): boolean;
  sample(): string;
}

/** As the costs are given: the least nanoseconds that are counted for one character that is tried. */
const ATOMS: readonly (readonly [source: string, cost: number, sample: string])[] = [
  ['a', 4, 'a'], ['b', 4, 'b'], [' ', 4, ' '], ['1', 4, '1'], ['ك', 4, 'ك'], ['s', 4, 'ſ'], ['\\u{61}', 4, 'a'], ['\\w', 4, 'a'], ['[ab]', 4, 'b'], ['.', 16, 'a'], ['[^!]', 16, 'ك'], ['\\p{L}', 80, '漢'], ['[\\p{L}\\p{N}]', 80, 'ك'], ['\\P{N}', 80, 'σ'], ['[\\0-\\u{10FFFF}]', 16, 'ك'], ['[\\u{80}-\\u{10FFFF}]', 16, 'é'], ['[Ā-\\uffff]', 16, '漢'],
];
const COUNTS: readonly (readonly [source: string, min: number, max: number])[] = [['*', 0, Infinity], ['+', 1, Infinity], ['?', 0, 1], ['{2}', 2, 2], ['{0,3}', 0, 3], ['{1,9}', 1, 9], ['{2,}', 2, Infinity], ['{0,40}', 0, 40], ['{20}', 20, 20], ['{1,100}', 1, 100]];

function character(roll: (sides: number) => number): Grown {
  const [source, cost, sample] = ATOMS[roll(ATOMS.length)] as (typeof ATOMS)[number];
  const alone = new RegExp(`^${source}$`, 'iu');
  return {
    source, sample: () => sample,
    run(text, at, next, steps) {
      steps.count += cost;
      return at < text.length && alone.test(text[at] as string) && next(at + 1);
    },
  };
}

const EDGE: Grown = { source: '\\b', sample: () => '', run: (text, at, next) => /\w/.test(text[at - 1] ?? '') !== /\w/.test(text[at] ?? '') && next(at) };
const START: Grown = { source: '^', sample: () => '', run: (_text, at, next) => at === 0 && next(at) };

function many(body: Grown, [written, min, max]: (typeof COUNTS)[number], lazy: boolean): Grown {
  const go = (text: string, at: number, count: number, next: Next, steps: { count: number }): boolean => {
    const more = (): boolean => count < max && body.run(text, at, (to) => (to > at || count < min) && go(text, to, count + 1, next, steps), steps);
    if (count < min) return more();
    return lazy ? next(at) || more() : more() || next(at);
  };
  return { source: `${body.source}${written}${lazy ? '?' : ''}`, sample: () => body.sample().repeat(Math.max(1, min)), run: (text, at, next, steps) => go(text, at, 0, next, steps) };
}

function row(parts: readonly Grown[]): Grown {
  const go = (index: number, text: string, at: number, next: Next, steps: { count: number }): boolean => {
    const part = parts[index];
    return part ? part.run(text, at, (to) => go(index + 1, text, to, next, steps), steps) : next(at);
  };
  return { source: parts.map(({ source }) => source).join(''), sample: () => parts.map((part) => part.sample()).join(''), run: (text, at, next, steps) => go(0, text, at, next, steps) };
}

const either = (branches: readonly Grown[], pick: number): Grown => ({
  source: `(${branches.map(({ source }) => source).join('|')})`, sample: () => (branches[pick] as Grown).sample(),
  run: (text, at, next, steps) => branches.some((branch) => branch.run(text, at, next, steps)),
});

/** A pattern over a small alphabet, in which nearly everything overlaps with everything. */
function grow(roll: (sides: number) => number, depth: number): Grown {
  const part = (): Grown => {
    const group = depth > 0 && roll(3) === 0;
    const body = group ? either(Array.from({ length: 1 + roll(3) }, () => grow(roll, depth - 1)), 0) : character(roll);
    return roll(3) > 0 ? body : many(body, COUNTS[roll(COUNTS.length)] as (typeof COUNTS)[number], roll(4) === 0);
  };
  return row([...(roll(8) === 0 ? [START] : roll(8) === 0 ? [EDGE] : []), ...Array.from({ length: 1 + roll(5) }, part)]);
}

/** Words of unequal length, one of them inside another or not, with gaps between: what the distance between two matches is worked out from. */
function wordy(roll: (sides: number) => number): Grown {
  const letter = (): Grown => {
    const [source, cost] = [['a', 4], ['b', 4], ['.', 16]][roll(9) === 0 ? 2 : roll(2)] as [string, number];
    return { source, sample: () => (source === '.' ? 'a' : source), run: (text, at, next, steps) => ((steps.count += cost), at < text.length && (source === '.' || text[at] === source) && next(at + 1)) };
  };
  const word = (): Grown => row(Array.from({ length: 1 + roll(6) }, letter));
  const words = (): Grown => either(Array.from({ length: 1 + roll(4) }, word), 0);
  const gap = (): Grown => many(letter(), COUNTS[[2, 4, 7][roll(3)] as number] as (typeof COUNTS)[number], false);
  return row([words(), ...(roll(2) === 0 ? [words()] : []), gap(), words(), ...(roll(2) === 0 ? [gap(), word()] : []), row([{ source: '#', sample: () => '#', run: (_text, _at, _next, steps) => ((steps.count += 4), false) }])]);
}

/** Texts on which a pattern goes on from more places than one of its words alone would let it. The steps are counted by hand. */
const COUNTED: readonly (readonly [source: string, unit: string, least: number])[] = [
  // Each word stands at every sixth place at most, and one of the three at every place.
  ['(abcabc|bcabca|cabcab).{0,20}#', 'abc', 1990 * 20 * 16],
  // Two words that end at the same place: both go on from there.
  ['(abcdefgh|efgh).{0,3}abcdefgh.{0,99}#', 'abcdefgh', 2 * 245 * 95 * 16],
  // The end of a group is not the end of the pattern.
  ['(ab.{0,40})#', 'ab', 980 * 39 * 16],
];

/** Patterns that are taken, the costliest first. The same ones every time. */
const TAKEN = (() => {
  const roll = dice(20261226);
  const taken = new Map<string, Grown>();
  for (let made = 0; made < 12_000; made += 1) {
    const grown = row([grow(roll, 2), ...(roll(2) === 0 ? [character(roll)] : [])]);
    if (patternProblem(grown.source) === undefined) taken.set(grown.source, grown);
  }
  return [...taken.values()].sort((left, right) => patternCost(right.source) - patternCost(left.source));
})();
/** Its own words again and again: from every one of them, the pattern gets far. */
const own = (grown: Grown): string => fill(grown.sample() || 'a');

test('an engine that tries one way after the other never does more than what a pattern costs', () => {
  const tried = [...TAKEN.slice(0, 150), ...TAKEN.slice(150).filter((_, index) => index % 6 === 0)];
  assert.ok(tried.length > 500, `${tried.length} patterns`);
  let closest = 0;
  for (const grown of tried) {
    // A repetition without an end needs a deep stack here, so it gets a shorter text.
    const length = /[*+]|,\}/.test(grown.source) ? 500 : PATTERN_TEXT_CHARS;
    for (const whole of [own(grown), fill('ab '), fill('a')]) {
      const text = whole.slice(-length);
      const steps = { count: 0 };
      for (let at = 0; at <= text.length; at += 1) if (grown.run(text, at, () => true, steps)) break;
      const cost = patternCost(grown.source);
      assert.ok(steps.count <= cost, `${grown.source} took ${steps.count} of ${cost} on ${text.slice(0, 20)}`);
      closest = Math.max(closest, steps.count / cost);
    }
  }
  for (const [source, unit, least] of COUNTED) assert.ok(patternCost(source) >= least, `${source} costs ${patternCost(source)}, and takes ${least} on ${unit}`);
  const roll = dice(7);
  for (let made = 0; made < 700; made += 1) {
    const grown = wordy(roll);
    const cost = patternCost(grown.source);
    if (cost > 3 * MS) continue;
    for (const unit of [grown.sample().replace('#', ''), wordy(roll).sample().replace('#', ''), 'ab', 'a']) {
      const steps = { count: 0 };
      const text = unit.repeat(PATTERN_TEXT_CHARS).slice(0, PATTERN_TEXT_CHARS);
      for (let at = 0; at <= text.length; at += 1) grown.run(text, at, () => true, steps);
      assert.ok(steps.count <= cost, `${grown.source} took ${steps.count} of ${cost} on ${text.slice(0, 20)}`);
    }
  }
  // The bound means something: one of them comes near it.
  assert.ok(closest > 0.5, `${closest}`);
});

test('no pattern that is taken is slow, in any script', () => {
  const limit = (MAX_PATTERN_COST / MS) * MARGIN * slowness();
  const named = ['.{0,30}x', '[^!]{0,30}\\u{61}', '.{1,30}σ', '.{0,6}.{0,6}x', '\\p{L}{0,8}x', '\\p{L}{1,8}q', '\\p{L}\\p{L}qqqq', '[^\\p{P}\\p{Z}]{0,5}x', '\\w{0,9}\\w{0,9}x', '(?:.|a){0,2}x', 'is .{0,40} (x|y)', '[كبتثجحخدذرزسش]{0,20}x', '(?:.?.?){2}x', ...SPANS.map((one) => `${one}{0,12}x`), ...SPANS.map((one) => `${one}{20}x`), `^${'[Ā-\\u{10FFFF}]'.repeat(9)}x`];
  for (const source of [...named, ...FINE]) {
    assert.equal(patternProblem(source), undefined, source);
    const ms = slowest([source], TEXTS);
    assert.ok(ms < limit, `${source} took ${ms.toFixed(1)} of ${limit.toFixed(1)} ms`);
  }
  for (const grown of TAKEN.slice(0, 120)) {
    const ms = slowest([grown.source], [own(grown), ...TEXTS.slice(0, 7)]);
    assert.ok(ms < limit, `${grown.source} took ${ms.toFixed(1)} of ${limit.toFixed(1)} ms`);
  }
});

/** As many different patterns of one shape as a budget lets through. */
function filled(shape: (index: string) => string, budget: number): string[] {
  const sources: string[] = [];
  for (let cost = 0, index = 0; ; index += 1) {
    const source = shape(`q${index.toString(36)}`);
    cost += patternCost(source);
    if (cost > budget) return sources;
    sources.push(source);
  }
}
/** The shapes that come nearest to what they cost, when measured. */
const WORST: readonly ((index: string) => string)[] = [(x) => `.{7}${x}`, (x) => `σ{20}${x}`, (x) => `.a.b.${x}`, (x) => `\\w{0,9}\\w{0,9}${x}`, (x) => `\\p{L}{0,8}${x}`, (x) => `\\p{L}\\p{L}${x}`, (x) => `.{0,6}.{0,6}${x}`, (x) => `.{0,30}${x}`, (x) => `.{0,65}${x}`, (x) => `\\ba${x}`, (x) => x, ...SPANS.map((one) => (x: string) => `${one}{20}${x}`), (x) => `^${'[Ā-\\u{10FFFF}]'.repeat(4)}${x}`];

test('the most that packs and overlays of one tenant can hold stays within a quarter of a second', () => {
  const whole = MAX_PACKS_COST + 4 * MAX_OVERLAY_COST;
  assert.ok(whole <= 250 * MS);
  const limit = 250 * MARGIN * slowness();
  for (const shape of WORST) {
    const sources = filled(shape, whole);
    assert.ok(sources.length > 30, shape('x'));
    const ms = slowest(sources, ['ك', '漢', 'σ', 'ab', 'aك漢😀'].map(fill));
    assert.ok(ms < limit, `${sources.length} of ${shape('x')} took ${ms.toFixed(0)} of ${limit.toFixed(0)} ms`);
  }
});

const pack = loadTree(samplePack());
const NAMES = new Set(pack.hooks.keys());
const overlay = (rest: object) => () => readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest });
const routes = (sources: readonly string[]): object => ({ routing: Array.from({ length: Math.ceil(sources.length / 64) }, (_, index) => ({ id: `r${index}`, reason: 'x', all: sources.slice(index * 64, (index + 1) * 64), agent: 'orders' })) });

test('what a tenant adds has a small budget of its own, in every place a pattern can stand', () => {
  const heavy = (count: number): string[] => Array.from({ length: count }, (_, index) => `\\p{L}{0,77}\\p{L}{0,77}${'0123456789!@#%&_'[index]}`);
  assert.throws(overlay({ agents: { orders: { addPatterns: heavy(15) } } }), codeOf('validation_failed', /can take too long/));
  for (const slow of ['(a+){2,60}b', '(a*){1,60}b', '(a+){20}b', '(?:a+){10}b', '(.*a){20}', ...heavy(1)]) {
    assert.throws(overlay({ agents: { orders: { addPatterns: [slow] } } }), codeOf('validation_failed', /can take too long/));
    assert.throws(overlay({ routing: [{ id: 'r', reason: 'x', all: [slow], agent: 'orders' }] }), codeOf('validation_failed', /can take too long/));
    assert.throws(overlay({ actions: { change: { 'orders.track': { slots: { order: { pattern: slow } } } } } }), codeOf('validation_failed', /can take too long/));
  }
  for (const shape of WORST) {
    const sources = filled(shape, MAX_OVERLAY_COST);
    applyOverlay(pack.content, overlay(routes(sources))(), NAMES);
    assert.throws(overlay(routes([...sources, ...filled((x) => shape(`z${x}`), MAX_OVERLAY_COST).slice(0, 2), shape('zz')])), codeOf('validation_failed', /patterns: .*together/));
  }
  // The same one in many places is run once.
  applyOverlay(pack.content, overlay(routes(Array.from({ length: 640 }, () => '.{0,20}x')))(), NAMES);
});

test('the patterns of a pack have a limit together, and so have the packs of one tenant', async () => {
  const wide = (index: string): string => `.{0,20}${index}`;
  const withPatterns = (id: string, budget: number): ReturnType<typeof samplePack> => {
    const tree = samplePack();
    const sources = filled((x) => wide(`${id}${x}`), budget);
    tree['routing.json'].rules.push(...Array.from({ length: Math.ceil(sources.length / 64) }, (_, index) => ({ id: `more${index}`, reason: 'x', all: sources.slice(index * 64, (index + 1) * 64), agent: 'orders' })));
    return tree;
  };
  assert.throws(() => checkFiles(filesOf(withPatterns('a', MAX_PACKS_COST * 1.05)), HOOKS), codeOf('validation_failed', /patterns: .*together/));
  const { content, hooks, patternCost: cost } = checkFiles(filesOf(withPatterns('a', MAX_PACKS_COST * 0.6)), HOOKS);
  assert.ok(cost > MAX_PACKS_COST * 0.5);
  const packs = ['one', 'two', 'three', 'four', 'five'].map((id): LoadedPack => ({ ...pack, id, content: { ...content, agents: [], actions: [] }, hooks, patternCost: cost }));
  const packsOf = (all: readonly LoadedPack[], ids: readonly string[]) => createPackRegistry({ packs: all, installed: async () => ids }).packs(tenantScope('demo-shop'));
  assert.equal((await packsOf(packs, ['one'])).length, 1);
  await assert.rejects(packsOf(packs, ['one', 'two']), codeOf('unavailable', /patterns .*together/));
  const light = packs.map((one) => ({ ...one, patternCost: 0 }));
  assert.equal((await packsOf(light, ['one', 'two', 'three', 'four'])).length, 4);
  await assert.rejects(packsOf(light, light.map(({ id }) => id)), codeOf('unavailable', /4 packs/));
});

/** Eight words that differ only at their ends: half a millisecond to judge. */
const HARD = `(${Array.from({ length: 8 }, (_, index) => `${'a'.repeat(16)}${'bcdefghi'[index]}`).join('|')})aaaaaaa`;
/** Far more than checking takes here, and little enough that nobody waits for it. */
const CHECK_MS = 250;

test('refusing a pattern takes no time, whatever numbers and shapes it is written with', () => {
  const nested = (part: string, more: string, end: string): string => `${part.repeat(Math.floor(190 / (part.length + end.length)))}${more}${end.repeat(Math.floor(190 / (part.length + end.length)))}`;
  const hard = [
    'a{9999999}'.repeat(20), `(?:${'a{12499999}|'.repeat(15)}a)`, 'a{1000}'.repeat(28), nested('(?:', 'a', '){9}'), nested('(', 'a', '){1,999}'), nested('(?:a|', 'b', ')?'), nested('(', 'a?', ')'), `${'(a|b)'.repeat(3)}${'a'.repeat(180)}`,
    `(${'a|'.repeat(11)}a)${'a'.repeat(170)}`, `(${'aaaab|'.repeat(11)}b)${'ab'.repeat(60)}`, '\\p{L}'.repeat(40), '.?'.repeat(100), '['.repeat(200), '('.repeat(200), '|'.repeat(200), '\\u'.repeat(100), 'a?'.repeat(100), '(a|b)?'.repeat(33),
  ];
  const limit = CHECK_MS * slowness();
  // As many as a large overlay could hold, were they looked at.
  for (const source of hard) assert.ok(quicker(() => { for (let index = 0; index < 100; index += 1) patternProblem(source); }) < limit, source);
  const many = Array.from({ length: 6000 }, (_, index) => `${'a{9999999}'.repeat(19)}${index}`);
  assert.ok(timed(() => assert.throws(overlay(routes(many)), codeOf('validation_failed'))) < limit);
  // Each would be taken alone, and takes long to judge: once they are too much together, no more is looked at.
  const fitting = Array.from({ length: 1200 }, (_, index) => `${HARD}${index}`);
  assert.ok(timed(() => assert.throws(overlay(routes(fitting)), codeOf('validation_failed', /together/))) < limit);
});

test('the largest overlay that is let through is checked in a small time', () => {
  const limit = CHECK_MS * slowness();
  const added = (index: number): any => ({
    agent: 'orders', subAgent: 'status',
    action: {
      id: `custom.a${index}`, title: { en: 'x' }, description: 'x', access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', confirmation: 'never', dataClassification: 'public', idempotent: true,
      slots: Array.from({ length: 12 }, (_, slot) => ({ name: `s${slot}`, type: 'enum', required: false, description: 'x', values: ['a', 'b', 'c'] })), resultMasking: Array.from({ length: 12 }, () => ({ path: '/*/*/*', strategy: 'drop' })),
      personalFields: Array.from({ length: 20 }, (_, field) => `p${field}`), plainFields: Array.from({ length: 20 }, (_, field) => `q${field}`),
    },
  });
  const patterns = filled((x) => `a${x}`, MAX_OVERLAY_COST);
  const large = { ...routes(patterns), actions: { add: Array.from({ length: 40 }, (_, index) => added(index)), change: { 'orders.track': { addPatterns: patterns.slice(0, 32) } } } };
  assert.ok(timed(() => applyOverlay(pack.content, overlay(large)(), NAMES)) < limit);
  // Texts that a search starting again at every place would take long on.
  const template = added(0);
  template.action.binding = { target: { kind: 'fixture' }, resultMapping: Array.from({ length: 64 }, (_, index) => ({ to: `/a${index}`, template: '{{'.repeat(1024) })) };
  assert.ok(timed(() => assert.throws(overlay({ actions: { add: [template] } }), codeOf('validation_failed', /placeholder/))) < limit);
});

test('an overlay that is too large is refused before it is looked at', () => {
  const deep = JSON.parse(`${'['.repeat(5000)}${']'.repeat(5000)}`) as unknown;
  const large = [{ routing: Array.from({ length: 2_000_000 }, () => 1) }, { pack: 'x'.repeat(300_000) }, { routing: [deep] }, { ['x'.repeat(300_000)]: 1 }, routes(Array.from({ length: 12_000 }, (_, index) => `a${index}`))];
  for (const rest of large) assert.ok(timed(() => assert.throws(overlay(rest), codeOf('validation_failed', /too large/))) < CHECK_MS * slowness());
});
