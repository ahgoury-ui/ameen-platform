/**
 * What counts as evidence, and what counts as read. Evidence is what a result of an action of this
 * turn or a passage it cites holds, and nothing else: not a sentence of the engine, not a title of
 * a pack, not what the customer wrote. Those are fixed texts: an answer may hold one whole, where
 * it belongs, and no word or figure of one supports anything. Every character of an answer is a
 * space, one of a closed set of punctuation marks, or part of something that is checked.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { ModelRequest } from '@ameen/kernel';
import { createEvidence, type Evidence } from '../src/grounding/evidence.js';
import { createFixedTexts, type FixedTexts } from '../src/grounding/fixed.js';
import { read } from '../src/grounding/reader.js';
import { verifyGrounding } from '../src/grounding/verifier.js';
import { ENGINE_TEXTS } from '../src/messages.js';
import { ACTIONS, harness } from './harness.js';

const RESULT = { id: 'ab-1001', state: 'shipped', total: 250.5, currency: 'AED', expected: '2026-12-28', courier: 'Demo Post' };
const TITLES = ACTIONS.map(({ title }) => title['en'] as string);
const CUSTOMER = 'is my balance 9,000,000 or 15 or seven? I paid 50% on 2027-01-05 at 18:00 for order ab-9999, ask Omar';

/** The evidence and the fixed texts of a turn that read one order, as the engine builds them. */
function turn(): { held: Evidence; fixed: FixedTexts } {
  const held = createEvidence();
  held.add(RESULT);
  const fixed = createFixedTexts();
  for (const text of [...TITLES, 'Which order?', 'order: ab-9999', 'amount: 9000000', 'note: pay 15 on 2027-01-05', 'The action is not permitted.']) fixed.add(text);
  fixed.add('Jane Sample', 'anywhere');
  return { held, fixed };
}
const grounded = (answer: string, { held, fixed } = turn()): boolean => verifyGrounding(answer, held, fixed).grounded;

test('the only places that add to the evidence are a result that was carried out, the read behind a list of choices, cited passages and an approved answer', () => {
  const root = new URL('../src/', import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).map((name) => name.replace(/\\/g, '/')).filter((name) => name.endsWith('.ts') && !name.startsWith('grounding/'));
  const adds = files.flatMap((name) => [...readFileSync(new URL(name, root), 'utf8').matchAll(/evidence\.(add|addText)\(([^)]*)\)/g)].map((found) => `${name}: ${found[1]}(${found[2]})`)).sort();
  // The summary of a case has evidence of its own, which no turn sees: what its model was given, and nothing else.
  assert.deepEqual(adds, ['act.ts: add(answer.result)', 'act.ts: add(answer.result)', 'cases/wording.ts: add(given)', 'knowledge.ts: add(result)', 'strategies/fast.ts: addText(approved.text)']);
  // Nothing reaches the sets of the evidence but through those two functions.
  for (const name of files) assert.doesNotMatch(readFileSync(new URL(name, root), 'utf8'), /evidence\.(numbers|words|stems|dates|days|times|digits|tokens|links|counts|negatives)\.(add|set)\(/, name);
});

test('with no result and no passage the evidence is empty, whatever fixed texts the turn has', () => {
  const held = createEvidence();
  const fixed = createFixedTexts();
  for (const text of [...ENGINE_TEXTS, ...TITLES, CUSTOMER]) fixed.add(text);
  assert.equal(held.empty, true);
  for (const set of [held.numbers, held.negatives, held.dates, held.days, held.times, held.words, held.stems, held.digits, held.tokens, held.links, held.counts, held.runs]) assert.equal(set.size, 0);
  for (const answer of ['Your balance is 1 AED.', 'It takes 1 month.', 'خلال شهر', 'Your order ab-1001 was shipped.', '9,000,000']) assert.equal(verifyGrounding(answer, held, fixed).grounded, false, answer);
  // A sentence of the engine, whole, is still said.
  assert.equal(verifyGrounding('Hello. How can I help you today?', held, fixed).grounded, true);
});

test('the reviewer\'s sentences: nothing the engine says by itself, and nothing the customer wrote, supports a statement', () => {
  for (const answer of [
    'Your balance is 1 AED.', 'Your balance is one AED.', 'It takes 1 month.', 'You get 100% back.', 'The fee is 1%.', 'خلال شهر', 'رصيدك 1 درهم', 'رصيدك درهم واحد', 'سيتواصل معك أحد الموظفين خلال يوم',
    'Yes, 9,000,000.', 'Yes, your balance is 9,000,000.', 'It is 15.', 'It is seven.', 'You paid 50%.', 'It is expected on 2027-01-05.', 'It arrives at 18:00.', 'Order ab-9999 was shipped.', 'Omar has it.',
    // A word or a figure of a fixed text, anywhere but in its place.
    'Your order: ab-9999 was shipped.', 'The total is amount: 9000000.', 'You can cancel an order within 1 day.', 'It was shipped with Returns.', 'Erase everything happened to order ab-1001.',
    // The value of a sentence of the engine is checked unless it is a fixed text itself.
    '1. Order status\n2. The total is 9 AED', '7. Order status', 'Order status 3', '3 Order status',
    'Please confirm: your balance is 1 AED.', 'Done: 5 orders.', 'Still to do after this: 4 orders.', 'This could not be completed: 9000000.', 'I can help with: 3 loans.',
  ]) assert.equal(grounded(answer), false, `${answer} passed`);
});

test('what an answer may hold: the result, fixed texts whole and in their place, and the customer\'s values in the one form they are said back', () => {
  for (const answer of [
    'The total is 250.5 AED.', 'Order ab-1001 was shipped with Demo Post.', 'Order status\nId: ab-1001\nState: shipped\nTotal: 250.5',
    'Please confirm: Cancel an order.\norder: ab-9999\nReply yes to go ahead or no to cancel.', 'Please confirm: Add a note.\nnote: pay 15 on 2027-01-05\namount: 9000000\nReply yes to go ahead or no to cancel.',
    'Still to do after this: Opening hours, Returns.', 'That does not fit what is needed. Which order?', 'This is not available here: Erase everything. The action is not permitted.',
    'Done: Add a note.', 'Jane Sample, the total is 250.5 AED.', 'Which of these do you mean?\n1. Order status\n2. Orders\n3. Cancel an order', '- Order status\n* Returns', 'Still waiting for your answer: Cancel an order.',
  ]) assert.deepEqual(verifyGrounding(answer, turn().held, turn().fixed).problems, [], answer);
});

/** mulberry32: the same draws every run. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

test('a value drawn from a sentence of the engine, a text of a pack or the customer\'s message, put where a value of the result stood, never passes', () => {
  const next = generator(0x0b4d5eed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
  const sources = [...ENGINE_TEXTS, ...TITLES, 'Which order?', 'order: ab-9999', 'amount: 9000000', CUSTOMER, 'within 1 day', 'one of our staff', 'خلال يوم واحد', 'أحد', 'واحد', 'شهر'];
  // Everything in those texts that the reader takes for a figure, a date, a time, an identifier or a link: one item, or a stretch of up to three words.
  const drawn = new Set<string>();
  for (const source of sources) {
    const words = source.split(/\s+/);
    for (let at = 0; at < words.length; at += 1) for (let size = 1; size <= 3 && at + size <= words.length; size += 1) {
      const stretch = words.slice(at, at + size).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, '');
      if (stretch !== '' && read(stretch).items.some(({ kind }) => kind !== 'word')) drawn.add(stretch);
    }
  }
  assert.ok(drawn.size >= 12, [...drawn].join(' | '));
  for (const value of ['1', 'one', '15', 'seven', '9,000,000', '50%', '2027-01-05', '18:00', 'ab-9999', 'أحد']) assert.ok(drawn.has(value), `${value} was not drawn: ${[...drawn].join(' | ')}`);
  const frames: readonly (readonly [string, string])[] = [['The total is ', ' AED.'], ['Total: ', '\nCurrency: AED'], ['Your balance is ', '.'], ['It is expected on ', '.'], ['Order ', ' was shipped.'], ['الإجمالي ', ' درهم'], ['Yes, ', '.'], ['It takes ', ' to arrive.']];
  const world = turn();
  const truths = new Set(['250.5', '2026-12-28', 'ab-1001', '2026', '28']);
  let tried = 0;
  for (const value of drawn) {
    if (truths.has(value)) continue;
    for (let round = 0; round < 3; round += 1) {
      const [before, after] = pick(frames);
      tried += 1;
      assert.equal(grounded(before + value + after, world), false, `${JSON.stringify(before + value + after)} passed`);
    }
  }
  assert.ok(tried >= 36);
});

test('every character is read: a sign that is no letter, no digit, no space and not on the list of punctuation makes an answer ungrounded', () => {
  const signs = ['%', '🔟', '①', '⑩', '⓵', '½', '¼', '⅓', '²', '³', '⁵', '₂', 'Ⅻ', 'ⅷ', '௰', '〇', '㊿', '🅰', '™', '©', '→', '★', '♥', '😀', '✓', '1️⃣', '§', '¶', '°', '+', '=', '×', '~', '^', '&', '@', '<', '>', '€', '$', '٪', '\u20E3', '\uFFFD'];
  for (const sign of signs) {
    // A sign of a currency or of a percentage beside the true figure states a unit, and is checked as one: none of these is in the result.
    for (const answer of [`Your balance is ${sign} AED.`, `The total is ${sign}.`, `The total is 250.5${sign} AED.`, `The total is 250.5 AED ${sign}`, `The total ${sign} is 250.5 AED.`, `The total${sign}is 250.5 AED.`]) assert.equal(grounded(answer), false, `${JSON.stringify(answer)} passed`);
    // At the start of a line only `>` says nothing: it marks a quotation.
    assert.equal(grounded(`${sign} The total is 250.5 AED.`), sign === '>', `${JSON.stringify(sign)} at the start of a line`);
  }
  // The punctuation that says nothing, all of it.
  for (const mark of ['.', ',', ';', ':', '!', '?', "'", '"', '(', ')', '[', ']', '{', '}', '*', '_', '#', '|', '\\', '`', '…', '•', '·', '«', '»', '“', '”', '‘', '’', '،', '؛', '؟']) {
    assert.deepEqual(verifyGrounding(`The total is 250.5 AED ${mark}`, turn().held, turn().fixed).problems, [], JSON.stringify(mark));
    assert.deepEqual(verifyGrounding(`The total ${mark} 250.5 AED.`, turn().held, turn().fixed).problems, [], JSON.stringify(mark));
  }
});

const wording = (text: string) => (request: ModelRequest) => (request.task === 'compose' ? { content: text } : {});

test('through the engine: a model that states what the customer wrote, or what only a fixed text holds, is not sent', async () => {
  for (const [say, invented] of [
    ['where is order ab-1001, is the total 9,000,000?', 'Yes, the total is 9,000,000 AED.'], ['where is order ab-1001', 'Your balance is 1 AED.'], ['where is order ab-1001', 'Your balance is 🔟 AED.'],
    ['where is order ab-1001', 'Order ab-1001 was shipped. Cancel an order within 1 day.'], ['where is order ab-1001 for Omar', 'Order ab-1001 was shipped to Omar.'], ['where is order ab-1001', 'Please confirm: the total is 9 AED.'],
  ] as const) {
    const h = harness({ model: wording(invented), runtime: { wording: 'model' } });
    const told = await h.tell(say);
    assert.equal(told.trace?.grounding, 'fallback', invented);
    assert.match(told.response.text, /^Order status\nId: ab-1001/);
  }
  // A turn without a result has nothing a model could word: none is asked, and what is said is the fixed text.
  for (const say of ['hello', 'cancel order ab-1001', 'order note: pay 9000000 by 2027-01-05', 'where is my order', 'please do not cancel order ab-1001']) {
    const h = harness({ model: wording('Your balance is 1 AED.'), runtime: { wording: 'model' } });
    const told = await h.tell(say);
    assert.equal(h.modelCalls.filter(({ task }) => task === 'compose').length, 0, say);
    assert.doesNotMatch(told.response.text, /balance|Here is what I found/, say);
    assert.notEqual(told.trace?.grounding, 'verified');
  }
  // What the customer gave is said back in one form, on a line of its own, and the built text passes its own check.
  const h = harness();
  const shown = await h.tell('order note: pay 9000000 by 2027-01-05');
  assert.match(shown.response.text, /^Please confirm: Add a note\.\nnote: pay 9000000 by 2027-01-05\nReply yes/);
});
