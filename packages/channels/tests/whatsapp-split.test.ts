/** Dividing long texts: nothing is lost, and a number stays with what belongs to it. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, splitText } from '../src/index.js';

const bare = (text: string): string => text.replace(/\s+/gu, '');
const whole = (text: string, max: number, last = max): string[] => {
  const parts = splitText(text, max, last);
  assert.equal(bare(parts.join('')), bare(text), 'something was lost');
  for (const [index, part] of parts.entries()) assert.ok(part.length <= (index === parts.length - 1 ? last : max) && part.trim() !== '', `part ${index} has ${part.length}`);
  return parts;
};

test('signs that all belong to the one before them are cut by length, and never between the halves of one', () => {
  assert.deepEqual(splitText('\u200d'.repeat(2000), 600).map((part) => part.length), [600, 600, 600, 200]);
  for (const part of splitText(`${'\u{1f600}\u200d'.repeat(900)}`, 601)) assert.doesNotMatch(part, /[\uD800-\uDBFF]$/);
});

test('a text that fits is one message, and an empty one is none', () => {
  assert.deepEqual(splitText('  Hello.  ', 10), ['Hello.']);
  assert.deepEqual(splitText(' \n ', 10), []);
});

test('a long text is cut at a paragraph before a line, at a line before a sentence, at a sentence before a space', () => {
  assert.deepEqual(whole('First part here.\n\nSecond part is here\nand more.', 38), ['First part here.', 'Second part is here\nand more.']);
  assert.deepEqual(whole('One line is here. Yes.\nAnother line is here', 38), ['One line is here. Yes.', 'Another line is here']);
  assert.deepEqual(whole('One sentence is here. Another one is here', 38), ['One sentence is here.', 'Another one is here']);
  assert.deepEqual(whole('only words and words and words', 20), ['only words and words', 'and words']);
});

test('a number is never parted from the word beside it, in English or in Arabic', () => {
  const texts = ['Your order costs AED 1,250.00 in all and arrives on 5 January 2027 at 14:30 hours with 3 parcels for you. ', 'المبلغ المستحق ١٬٢٥٠٫٠٠ درهم ويصل الطلب في ٥ يناير ٢٠٢٧ مع ٣ طرود لك. '];
  for (const text of texts) {
    const long = text.repeat(12);
    for (let max = 60; max < 200; max += 7) {
      const parts = whole(long, max);
      for (const part of parts.slice(0, -1)) assert.doesNotMatch(part, /[\p{N}.,٫٬]*\p{N}$/u, `ends with a number: ${part.slice(-20)}`);
      for (const part of parts.slice(1)) assert.doesNotMatch(part, /^\p{N}/u, `begins with a number: ${part.slice(0, 20)}`);
    }
  }
});

test('what a line with a colon names stays with it', () => {
  assert.deepEqual(whole('Some words before it.\nTotal to pay:\nAED 500', 36), ['Some words before it.', 'Total to pay:\nAED 500']);
});

test('the last part is short enough for its buttons and holds the question', () => {
  const lines = Array.from({ length: 200 }, (_, index) => `Line ${index}: AED ${index}.50 for item ${index}`).join('\n');
  const parts = whole(`${lines}\n\nCancel order DS-20417 for AED 99.00?`, LIMITS.text, LIMITS.buttonsText);
  assert.match(parts.at(-1) as string, /Cancel order DS-20417 for AED 99\.00\?$/);
});

test('a run without white space is cut between signs, never through one, and between the signs of a number only when there is nothing else', () => {
  for (const text of ['😀'.repeat(50), `${'x'.repeat(30)}12345${'y'.repeat(40)}`, '7'.repeat(100), 'é'.normalize('NFD').repeat(60)]) {
    const parts = whole(text, 33);
    for (const part of parts) assert.doesNotMatch(part, /^[\uDC00-\uDFFF\p{M}]|[\uD800-\uDBFF]$/u);
  }
  assert.ok(whole(`${'x'.repeat(30)}12345${'y'.repeat(40)}`, 33).some((part) => part.includes('12345')));
});

test('a text of nothing but numbers still goes out whole', () => {
  whole(Array.from({ length: 400 }, (_, index) => String(index * 7919)).join(' '), 100);
});

test('where every place stands beside a number, a cut between two numbers is taken before one between a number and its word', () => {
  assert.deepEqual(whole('AED 1,250 2,300 3,400 AED 9', 24), ['AED 1,250 2,300', '3,400 AED 9']);
});
