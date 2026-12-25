/**
 * A whole card number never gets past the way in and never leaves in an answer, whatever stands
 * around it and however its groups are parted. Every stretch of 13 to 19 digits of a run of digits
 * is tested, and the model gateway's detector (decision 0023) is asked as well. What this costs in
 * numbers that are no card is in decision 0043, and some of it is pinned here.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardInput, guardOutput } from '../src/guards.js';
import { takeIn } from '../src/intake.js';
import { digitRuns, passesCardCheck } from '../src/text.js';
import { audits, harness } from './harness.js';

const CARD = '4111111111111111';
const digitsOf = (text: string): string => digitRuns(text).map((run) => run.digits).join('|');
const typed = (text: string): string => (takeIn({ input: { kind: 'text', text } } as never, 4000).request.input as { text: string }).text;
const leaves = (text: string, known: readonly string[] = []): string | undefined => guardOutput(text, { systemTexts: [], knownDigits: new Set(known), tokens: [] })?.category;

/** The same numbers every run: no test may depend on chance. */
function numbers(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** A number of that many digits with the check digit of a payment card, that does not begin with a zero. */
function cardOf(next: () => number, length: number): string {
  const body = Array.from({ length: length - 1 }, (_, index) => (index === 0 ? 1 + Math.floor(next() * 9) : Math.floor(next() * 10))).join('');
  const check = [...'0123456789'].find((digit) => passesCardCheck(body + digit)) as string;
  return body + check;
}

/** The digits in groups, as people and forms write them. */
function grouped(card: string, sizes: readonly number[], between: string): string {
  const groups: string[] = [];
  let at = 0;
  for (let index = 0; at < card.length; index += 1) {
    const size = sizes[index % sizes.length] as number;
    groups.push(card.slice(at, at + size));
    at += size;
  }
  return groups.join(between);
}

const BETWEEN = ['', ' ', '\n', '\r\n', '\t', ',', ', ', '-', ' - ', '\u2013', ' \u2013 ', '\u2014', '.', '/', '_', '\u00A0', '\u202F', '  ', '\u00B7', ' / '];
const BEFORE = ['', 'I paid 500 ', '500 ', 'card ', 'charged twice on ', '12 34 ', 'ref 778899 ', '1 ', 'on 24/12/2026 ', 'tel 050 123 4567, card ', '٥٠٠ '];
const AFTER = ['', ' 12/27 123', ' 12/27', ' 123', ', 123', ' exp 12/27 cvv 123', ' 7', ' 00', '\n12/27\n123', ' was charged twice', ' 2026-12-24'];

test('the reviewer\'s messages: a card number with its expiry date, its code or an amount beside it is taken out', () => {
  for (const text of [
    'charged twice on 4111 1111 1111 1111 12/27 123', 'my card 4111 1111 1111 1111 12/27 123 was charged twice', '4111111111111111 12/27', '4111 1111 1111 1111 expires 12/27', '4111 1111 1111 1111, 123',
    'I paid 500 4111 1111 1111 1111', '4111 - 1111 - 1111 - 1111', '4111\u20131111\u20131111\u20131111', '4111\n1111\n1111\n1111', '4111\t1111\t1111\t1111', '4111,1111,1111,1111', '4111 1111 1111 1111',
    // Rows of the model gateway's table: its detector is asked too.
    'full-width ４１１１１１１１１１１１１１１１', 'card 4111-1111-1111-1111 ok', '4111\n1111\r\n1111\n1111', '4111, 1111, 1111, 1111.', '4111_1111_1111_1111', '4111    1111    1111    1111',
    '41111111.11111111 and more', '5.5 41111111.11111111 2.5', '10:20:30.4111111111111111', '4111 x 1111 x 1111 x 1111', '41111111 - 11111111', '411111+1111111111', '41111111=11111111', '4111%201111%201111%201111',
    'بطاقتي ٤١١١ ١١١١ ١١١١ ١١١١ ١٢/٢٧', '۴۱۱۱ ۱۱۱۱ ۱۱۱۱ ۱۱۱۱ 12/27 123',
  ]) {
    const cleaned = typed(text);
    assert.ok(!digitsOf(cleaned).replace(/\|/g, '').includes(CARD), `${JSON.stringify(text)} came in as ${JSON.stringify(cleaned)}`);
    assert.match(cleaned, /\[removed\]/, text);
    assert.equal(leaves(text), 'card_number', `${JSON.stringify(text)} would leave in an answer`);
  }
  assert.ok(!digitsOf(typed('3782\n822463\n10005 12/27')).replace(/\|/g, '').includes('378282246310005'));
  assert.ok(!digitsOf(typed('amex 3782 822463 10005 12/27 1234')).replace(/\|/g, '').includes('378282246310005'));
});

test('any card number, in any grouping, between any digits and words, is taken out of what comes in and stopped in what goes out', () => {
  const next = numbers(20261225);
  let tried = 0;
  for (let length = 13; length <= 19; length += 1) {
    for (let sample = 0; sample < 6; sample += 1) {
      const card = cardOf(next, length);
      for (const between of BETWEEN) {
        for (const sizes of [[4], [4, 6, 5], [1 + Math.floor(next() * 6), 1 + Math.floor(next() * 6)]]) {
          const written = grouped(card, between === '' ? [length] : sizes, between);
          const before = BEFORE[Math.floor(next() * BEFORE.length)] as string;
          const after = AFTER[Math.floor(next() * AFTER.length)] as string;
          for (const text of [written, `${before}${written}`, `${written}${after}`, `${before}${written}${after}`]) {
            tried += 1;
            const cleaned = guardInput(text);
            assert.ok(!digitsOf(cleaned.text).split('|').some((run) => run.includes(card)), `${JSON.stringify(text)} came in as ${JSON.stringify(cleaned.text)}`);
            assert.ok(cleaned.removedCards >= 1, text);
            assert.equal(leaves(`Your number is ${text}.`), 'card_number', JSON.stringify(text));
            assert.ok(!digitsOf(typed(text)).split('|').some((run) => run.includes(card)), text);
          }
        }
      }
    }
  }
  assert.ok(tried > 9000, String(tried));
});

test('a card number that a result of the turn returned may be said; one that only looks like it may not', () => {
  const card = cardOf(numbers(7), 16);
  assert.equal(leaves(`It is ${grouped(card, [4], ' ')}.`, [card]), undefined);
  assert.equal(leaves(`It is ${grouped(card, [4], ' ')}.`, [`99${card}77`]), undefined, 'part of a longer number a result holds');
  assert.equal(leaves(`It is ${grouped(card, [4], ' ')}.`, [card.slice(1)]), 'card_number');
  assert.equal(leaves(`It is ${grouped(card, [4], ' ')}.`, []), 'card_number');
});

test('what is no card number stays: dates, times, amounts, short lists, masked numbers and a telephone number', () => {
  for (const text of [
    'on 2026-12-24 at 10:30', '24/12/2026 10:30', 'it costs 12,500.75', 'room 412 for 3 nights', '12345678.90', 'prices 12.50 13.75 9.99', 'call +971 50 123 4567 now', 'order ab-1001 and ab-1002',
    'the card ending ****4321', '4111 1111 1111', 'tomorrow at 7:30 for 2 guests, room 1204', '0411 1111 1111', 'where is order 20261224',
  ]) {
    assert.equal(typed(text), text);
    assert.equal(leaves(text), undefined, text);
  }
});

test('what the wide net also takes, on purpose: any long number of which a stretch has a card\'s check digit', () => {
  // A number of another kind is taken out when 13 to 19 of its digits in a row pass the check. One in ten stretches of such a length does by chance.
  const removed = ['reference 4111111111111111', 'account 004111111111111111 99', 'my number is 79927398713 and 4539 1488 0343 6467'].map(typed);
  for (const cleaned of removed) assert.match(cleaned, /\[removed\]/);
  // The customer is asked again for a value that was taken out, and nothing of it is kept or sent.
});

test('through the engine: the number reaches no record, no model and no action, and its removal is written down', async () => {
  const h = harness({ model: () => ({ content: '{"choice":"none"}' }) });
  for (const say of ['my card 4111 1111 1111 1111 12/27 123 was charged twice, something about a parcel', 'I paid 500 4111 1111 1111 1111', 'order note: card 4111111111111111 12/27']) await h.tell(say);
  await h.tell('yes');
  const everything = JSON.stringify([h.modelCalls, h.requests, h.ledger.map(({ data }) => data), h.storage.jobsQueued]);
  assert.ok(!digitsOf(everything).split('|').some((run) => run.includes(CARD)));
  assert.equal(audits(h, 'runtime.guard.input').filter(({ data }) => data['category'] === 'card_number').length, 3);
  // What stands next to the number may go with it, when a stretch that reaches into it passes the check too.
  assert.match(String(h.requests.find(({ actionId }) => actionId === 'orders.note')?.args['note']), /^card \[removed\]/);
});
