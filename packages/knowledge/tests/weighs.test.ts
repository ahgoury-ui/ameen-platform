/** What of a page may be used without a person looking at it again. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { passagesOf } from '../src/chunk.js';
import { extract } from '../src/extract/index.js';
import { weighTheSame } from '../src/library/weighs.js';

const same = async (before: string, after: string): Promise<boolean> => {
  const [was, is] = await Promise.all([before, after].map(async (text) => passagesOf((await extract(text, 'markdown', DEFAULT_KNOWLEDGE_LIMITS)).blocks, 100)));
  return weighTheSame(was as never, is as never);
};

const PAGE = '# Returns\n\nWe like to help our customers.\n\nDeposits are refundable. Goods are taken back within 21 days.\n\n## Animals\n\nWell-behaved dogs sleep in the garden house.';
const change = (from: string, to: string): string => {
  assert.ok(PAGE.includes(from), from);
  return PAGE.replace(from, to);
};

test('a change of a figure, an amount, a time or a refusal waits, whichever way it goes', async () => {
  for (const [from, to] of [
    ['refundable', 'non-refundable'], ['refundable', 'nonrefundable'], ['refundable', 'not refundable'], ['21 days', '14 days'], ['21 days', 'three weeks'], [' Goods are taken back within 21 days.', ''], ['garden house.', 'garden house. Cats are refused.'],
    ['garden house.', 'garden house, except on Fridays.'], ['We like to help our customers.', 'We like to help our customers for 5 AED.'], ['We like to help our customers.', 'We don\'t like to help our customers.'], ['## Animals', '## Animals we do not take'], ['# Returns', '# Returns abroad'],
    ['garden house.', 'garden house for an extra charge.'], ['garden house.', 'garden house in July.'],
  ] as const) assert.equal(await same(PAGE, change(from, to)), false, `${from} -> ${to}`);
  for (const [before, after] of [
    ['العربون مسترد.', 'العربون غير مسترد.'], ['يفتح المكتب صباحا.', 'يفتح المكتب مساء.'], ['نرحب بالكلاب.', 'نرحب بالكلاب. ولا نستقبل القطط.'], ['نرحب بالكلاب.', 'يمنع دخول الكلاب.'], ['نرحب بالكلاب.', 'نرحب بالكلاب مقابل رسوم.'], ['نرحب بالكلاب.', 'نرحب بالكلاب باستثناء الكبيرة.'], ['نقبل العودة خلال ٢١ يوما.', 'نقبل العودة خلال ١٤ يوما.'],
  ] as const) assert.equal(await same(`# أ\n\n${before}`, `# أ\n\n${after}`), false, after);
});

test('other wording, and the same text put together otherwise, is used', async () => {
  for (const [from, to] of [['We like to help our customers.', 'We are happy to help our guests.'], ['garden house', 'summer house'], ['We like to help our customers.\n\n', '']] as const) assert.equal(await same(PAGE, change(from, to)), true, `${from} -> ${to}`);
  assert.equal(await same(PAGE, change('refundable. Goods', 'refundable.\n\nGoods')), true);
});
