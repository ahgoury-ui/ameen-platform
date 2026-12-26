/** What the worst question costs over a tenant that uses its whole quota: counted, and not only timed. Anybody may ask one. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { byWords, type Seen } from '../src/search/rank.js';
import { segmentOf } from '../src/search/segment.js';
import { MOST_WORK, Work } from '../src/search/work.js';
import { MOST_PARTS, askedIn } from '../src/text/asked.js';
import { Guesses, MOST_COMPARED } from '../src/text/near.js';
import { sameWith } from '../src/text/same.js';
import { Pace } from '../src/common.js';

const QUOTA = 1_000_000;
const SOURCE = 250_000;

/** Sources of short lines up to the quota of a tenant, `line` for the n-th. */
async function full(line: (n: number) => string, own: readonly (readonly string[])[] = []): Promise<{ seen: Seen[]; ask: (question: string) => Promise<{ found: number; work: Work; compared: number; parts: number; ms: number; stretch: number }> }> {
  const same = sameWith(own);
  const seen: Seen[] = [];
  let n = 0;
  for (let source = 0; source < QUOTA / SOURCE; source += 1) {
    const passages: { heading: string; text: string }[] = [];
    for (let size = 0; size < SOURCE;) {
      let text = '';
      while (text.length < 540) text += `${text === '' ? '' : '\n'}${line((n += 1))}`;
      passages.push({ heading: 'Prices', text });
      size += text.length;
    }
    seen.push({ key: `s${source}/v`, segment: await segmentOf({ title: 'Shop catalogue', passages }, same) });
  }
  return { seen, ask: async (question) => {
    const guesses = new Guesses([...seen.map(({ segment }) => segment.vocabulary), same.vocabulary]);
    const start = performance.now();
    let [stretch, since] = [0, 0];
    const work: Work = new Work(new Pace(async () => {
      stretch = Math.max(stretch, work.steps - since);
      since = work.steps;
    }));
    const parts = askedIn(question, same, (term, word) => (same.terms.has(term) || seen.some(({ segment }) => segment.terms.has(term)) ? undefined : guesses.of(term, word)));
    const found = (await byWords(parts, seen, work)).size;
    return { found, work, compared: guesses.compared, parts: parts.length, ms: performance.now() - start, stretch: Math.max(stretch, work.steps - since) };
  } };
}

/** Steps between two pauses: about 10 ms. */
const MOST_AT_ONCE = 40_000;
/** For the clock, wide: what is measured here is a tenth of it and less. Steps are what is held to. */
const SOON = 1400;
/** `most`: steps, less than twice of what is measured, so that a cost that grows is caught long before it is felt. */
const bounded = (what: string, { work, compared, parts, ms, stretch }: Awaited<ReturnType<Awaited<ReturnType<typeof full>>['ask']>>, most: number, soon = SOON): void => {
  assert.ok(work.steps <= most, `${what}: ${work.steps} steps`);
  assert.ok(stretch <= MOST_AT_ONCE, `${what}: ${stretch} steps without giving way`);
  assert.ok(work.done <= MOST_WORK, `${what}: ${work.done} places`);
  assert.ok(compared <= MOST_COMPARED, `${what}: ${compared} words compared`);
  assert.ok(parts <= MOST_PARTS, `${what}: ${parts} parts`);
  assert.ok(ms < soon, `${what}: ${ms} ms`);
};

test('a long list under one title: a word that is said two hundred times costs what it costs once', async () => {
  const { ask, seen } = await full((n) => `- sku${n} 5 aed`);
  const units = seen.reduce((sum, { segment }) => sum + segment.units, 0);
  assert.ok(units > 50_000, `${units}`);
  const once = await ask('what is the price of the catalogue?');
  assert.ok(once.found > 0, 'an ordinary question is answered at the full quota');
  const often = await ask(`what is the price of ${'the catalogue '.repeat(135)}?`);
  assert.equal(often.work.done, once.work.done);
  assert.equal(often.found, once.found);
  for (const question of [`what catalogue ${'catalogue '.repeat(190)}?`, `what aed ${'prices shop catalogue aed '.repeat(75)}?`, `what ${Array.from({ length: 300 }, (_, n) => `sku${n}`).join(' ')}`, `${'when how much 5 aed '.repeat(95)}`, 'how much aed and prices in the shop catalogue from abroad for two weeks']) bounded(question.slice(0, 40), await ask(question), 900_000);
});

test('two hundred thousand different words: those a mistake could mean are found by their first letter and length, and only so many are compared', async () => {
  const letters = (n: number): string => [...n.toString(26).padStart(5, '0')].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 26))).join('');
  const { ask } = await full((n) => Array.from({ length: 8 }, (_, at) => `s${letters(n * 8 + at)}`).join(' '));
  const misspelt = Array.from({ length: 280 }, (_, n) => `szzz${letters(n).slice(2)}`).join(' ');
  for (const question of [`what ${misspelt}?`, 'what is szzzzqx?']) bounded(question.slice(0, 40), await ask(question), 0);
});

test('synonyms that share their words, as many as a tenant may have, do not multiply the work', async () => {
  const groups = Array.from({ length: 200 }, (_, group) => Array.from({ length: 16 }, (_, n) => (n === 0 ? 'catalogue' : `word${String.fromCharCode(97 + (group % 26))}${String.fromCharCode(97 + n)} price`)));
  const { ask } = await full((n) => `- word${String.fromCharCode(97 + (n % 26))}b price 5 aed`, groups);
  for (const question of ['what is the price of the catalogue?', `what ${'catalogue price wordab '.repeat(80)}?`]) bounded(question.slice(0, 40), await ask(question), 1_500_000);
});

test('the worst question there is: every line, all its words, and as many ways to say each as there may be', async () => {
  const words = Array.from({ length: 24 }, (_, n) => `z${String.fromCharCode(97 + n)}${String.fromCharCode(97 + ((n * 7) % 26))}x`);
  const groups = words.map((one, at) => [one, ...Array.from({ length: 15 }, (_, n) => words[(at + n + 1) % 24] as string)]);
  const { ask } = await full((n) => `- ${words[n % 24]}`, groups);
  // The last one stops at the limit of places, after about two seconds of work.
  for (const [asked, most] of [[1, 1_100_000], [12, 10_000_000], [24, 16_000_000]] as const) bounded(`${asked} words`, await ask(`what ${words.slice(0, asked).join(' ')}?`), most, 14_000);
});

test('a question that would cost more than the limit finds nothing by its words', async () => {
  const same = sameWith([]);
  const segment = await segmentOf({ title: 'Lamps', passages: [{ heading: '', text: 'A lamp costs 5 AED.' }] }, same);
  const parts = askedIn('what does a lamp cost?', same, () => undefined);
  assert.equal((await byWords(parts, [{ key: 'a', segment }], new Work())).size, 1);
  assert.equal((await byWords(parts, [{ key: 'a', segment }], new Work(new Pace(), 1))).size, 0);
});
