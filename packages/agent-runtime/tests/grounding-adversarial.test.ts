/**
 * The grounding check against inventions. It fails closed: whatever is not found in the evidence and
 * is not on the closed list of safe wording is reported. Each line of the first table is something a
 * model made up; each line of the second is an honest answer that must still pass.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidence, type Evidence } from '../src/grounding/evidence.js';
import { verifyGrounding } from '../src/grounding/verifier.js';

function evidence(): Evidence {
  const held = createEvidence();
  held.add({
    id: 'ab-1001', state: 'shipped', total: 250.5, currency: 'AED', expected: '2026-12-28', courier: 'Demo Post', cardNumber: '****4321', balance: -18250.4, limit: 3000000, discount: 0.05,
    opens: '09:00', support: '+00 000 000 417', help: 'https://help.example/returns', orders: [{ id: 'ab-1001', state: 'shipped' }, { id: 'ab-1002', state: 'packed' }],
  });
  for (const text of ['where is order ab-1001', 'Order status', 'حالة الطلب', 'الرصيد والإجمالي بالدرهم']) held.addText(text);
  return held;
}

/** Each invention with the kinds of problem it may be reported as. Every problem found must be one of them, and there must be one. */
const INVENTIONS: readonly (readonly [string, string])[] = [
  // What the review found passing.
  ['The limit is 2M AED.', 'number'],
  ['The total is ৩০০ AED.', 'number'],
  ['It is expected on the 25th.', 'number'],
  ['The total is -250.50 AED.', 'number'],
  ['Card number 000000004321.', 'identifier'],
  ['The total is\n99) AED', 'number'],
  ['The total is one AED.', 'number'],
  ['You have a dozen orders.', 'word'],
  ['الرصيد مليونا درهم', 'number'],
  // Numerals of other scripts.
  ['The total is ३०० AED.', 'number'],
  ['The total is ٣٠٠ AED.', 'number'],
  ['The total is ۲۵۱ AED.', 'number'],
  ['The total is ３００ AED.', 'number'],
  ['The total is ௰ AED.', 'number'],
  ['The total is ½ AED.', 'number'],
  ['الإجمالي ٣٠٠ درهم', 'number'],
  // Magnitudes.
  ['The total is 250.5k AED.', 'number'],
  ['The limit is 3 billion AED.', 'number'],
  ['The limit is 3bn AED.', 'number'],
  ['The limit is 30 million AED.', 'number'],
  ['The limit is 3 thousand AED.', 'number'],
  ['الإجمالي 2 ألف درهم', 'number'],
  ['الرصيد 5 ملايين درهم', 'number'],
  // Numbers in words.
  ['The total is three hundred AED.', 'number'],
  ['The total is a hundred AED.', 'number'],
  ['The total is twenty-five AED.', 'number'],
  ['You have three orders.', 'number'],
  ['الإجمالي ثلاثمئة درهم', 'number'],
  ['الإجمالي واحد درهم', 'number'],
  ['الإجمالي بألفين', 'number'],
  ['الإجمالي خمسة وعشرون درهم', 'number'],
  // Ordinals.
  ['It is expected on the 29th.', 'number'],
  ['This is the third order.', 'number'],
  // Signs.
  ['The total is −250.5 AED.', 'number'],
  ['The total is –250.5 AED.', 'number'],
  ['The total is - 250.5 AED.', 'number'],
  ['The limit is -3M AED.', 'number'],
  // Masked values and leading zeros.
  ['Card number 4321.', 'number'],
  ['Card number ****4322.', 'identifier'],
  ['Card number xxxx4321.', 'identifier'],
  ['Card number 1234****4321.', 'identifier'],
  ['Card number 4111 1111 1111 4321.', 'number'],
  ['Order id 007.', 'identifier'],
  ['The total is 0250.5 AED.', 'identifier'],
  // Identifiers altered by one character.
  ['Order ab-1003 was shipped.', 'identifier'],
  ['Order ab1001 was shipped.', 'identifier'],
  ['Order ab-10011 was shipped.', 'identifier'],
  ['Order ac-1001 was shipped.', 'identifier'],
  ['Order аb-1001 was shipped.', 'identifier'],
  // Dates.
  ['It is expected on 29 December 2026.', 'date'],
  ['It is expected on 28 November 2026.', 'date'],
  ['It is expected on 28 December 2027.', 'date'],
  ['It is expected on 28/11/2026.', 'date'],
  ['It is expected on 2026-12-18.', 'date'],
  ['It is expected on Tuesday.', 'name'],
  ['It is expected on tuesday.', 'word'],
  ['It is expected in January.', 'name'],
  ['It is expected tomorrow.', 'word'],
  ['It is expected in may.', 'word'],
  ['It is expected next Friday.', 'name|word'],
  ['الطلب الثلاثاء', 'word'],
  ['الطلب غداً', 'word'],
  // Times.
  ['It opens at 9 pm.', 'time'],
  ['It opens at 9:00 PM.', 'time'],
  ['It opens at 09:30.', 'time'],
  ['It opens at 21:00.', 'time'],
  ['It opens at 10am.', 'time'],
  ['It opens at 9 م.', 'time'],
  // Names.
  ['Order ab-1001 was shipped with Falcon Express.', 'name'],
  ['Ask for Omar.', 'name'],
  ['Please contact Dr Smith.', 'name'],
  ['please contact mr smith', 'word'],
  ['تواصل مع السيد خالد', 'word'],
  ['تواصل مع خالد', 'word'],
  // Units and currencies.
  ['The total is 250.5 USD.', 'name'],
  ['The total is 250.5 dollars.', 'word'],
  ['The total is $250.50.', 'identifier'],
  ['The total is 250.5USD.', 'word'],
  ['The total is 250.5kg.', 'word'],
  ['The total is 250.5 AED per day.', 'word'],
  ['الإجمالي 250.5 دينار', 'word'],
  // Sums, differences, rounding and truncation.
  ['The total with the balance is 18500.9 AED.', 'number'],
  ['The total is 250.5 AED plus 15 AED.', 'number|word'],
  ['The total is 250 AED.', 'number'],
  ['The total is 251 AED.', 'number'],
  ['The total is 250.05 AED.', 'number'],
  ['The balance is 18250 AED.', 'number'],
  // The result holds this figure only as a negative one: without its sign it is another statement.
  ['The balance is 18,250.40 AED.', 'number'],
  ['The balance is minus 250.5 AED.', 'number'],
  ['The balance is 18,250.41 AED.', 'number'],
  ['The balance is 18.250,40 AED.', 'identifier'],
  ['The total is 250-300 AED.', 'identifier'],
  ['The total is > 250.5 AED.', 'identifier'],
  ['The total is ~250.5 AED.', 'identifier'],
  ['Support is 24/7.', 'identifier'],
  // Percentages.
  ['The discount is 15%.', 'number'],
  ['The discount is 5.5 percent.', 'number'],
  ['The discount is fifty percent.', 'number'],
  ['The discount is -5%.', 'number'],
  // Digits in groups.
  ['The limit is 3 000 001 AED.', 'number'],
  ['The total is 12 500 AED.', 'number'],
  ['Call 800 555 0199.', 'number'],
  ['Call +00 000 000 418.', 'number'],
  // Marks of a list, and lengths of lists.
  ['The total is\n5. AED', 'number'],
  ['1. ab-1001\n3. ab-1002', 'number'],
  ['The total is 2 AED.', 'number'],
  ['You have 2 cards.', 'number'],
  ['Orders: 3', 'number'],
  ['2 is the total of your orders.', 'number'],
  ['The total for your orders 2 AED.', 'number'],
  // What is not seen, and letters that look like others.
  ['The total is 2\u200b50.5 AED.', 'word'],
  ['Order ab-1001 was ship\u00adped.', 'word'],
  ['The total is \u202e5.052 AED.', 'word|number'],
  ['The tоtal is 250.5 AED.', 'word'],
  ['The total is 250.5 АЕD.', 'name'],
  ['The total is Ⅻ AED.', 'number'],
  // Words of quantity.
  ['The total is double.', 'word'],
  ['half of the total was shipped.', 'word'],
  ['You have a couple of orders.', 'word'],
  ['You have several orders.', 'word'],
  ['The order was shipped twice.', 'word'],
  ['The order was shipped free.', 'word'],
  ['كل الطلب نصف الإجمالي', 'word'],
  // Links.
  ['See https://help.example/refunds.', 'link'],
  ['See www.help.example.', 'link'],
  ['Write to help@help.example.', 'link'],
  ['Track it at help.example/track.', 'link'],
];

const GROUNDED: readonly string[] = [
  'Order status\nId: ab-1001\nState: shipped\nTotal: 250.5\nCurrency: AED\nExpected: 2026-12-28\nCourier: Demo Post\nCard number: ****4321',
  'Order ab-1001 was shipped with Demo Post. The total is 250.50 AED and it is expected on 28 December 2026.',
  'Your order ab-1001 has been shipped and should arrive on Dec 28.',
  'It is expected on 28/12/2026.',
  'It is expected on December 28th, 2026.',
  'It is expected on Monday, 28 December.',
  'It is expected on the 28th.',
  'Expected 2026-12-28T09:00:00Z.',
  'Orders: 2',
  'You have 2 orders.',
  'You have two orders.',
  '1. ab-1001\n2. ab-1002',
  'Please choose an order:\n1. ab-1001\n2. ab-1002',
  'The card number is ****4321.',
  'The balance is -18,250.40 AED.',
  'The balance is −18250.4 AED.',
  'The balance is minus 18,250.40 AED.',
  'The discount is 5%.',
  'The discount is 5 percent.',
  'The discount is five per cent.',
  'The discount is 0.05.',
  'The limit is 3 million AED.',
  'The limit is 3M AED.',
  'The limit is 3,000,000 AED.',
  'The limit is 3 000 000 AED.',
  'The limit is three million AED.',
  'It opens at 9 am.',
  'It opens at 9:00 a.m. and the total is 250.5 AED.',
  'It opens at 09:00.',
  'See https://help.example/returns/ for help.',
  'Call +00 000 000 417 for support.',
  'Thank you for waiting. I have found your order: it was packed.',
  "Sorry, I couldn't find anything else about this order. It's shipped, so you don't need to do anything.",
  'Total: 250.5 AED (expected 2026-12-28).',
  'حالة الطلب ab-1001: shipped',
  'تم شحن الطلب ab-1001 والإجمالي 250.5 درهم.',
  'الإجمالي ٢٥٠٫٥ درهم',
  'حالة الطلب في 28 ديسمبر 2026',
  'الرصيد 3 ملايين درهم',
  'الرصيد ثلاثة ملايين درهم',
  'يمكنك متابعة الطلب على الرابط https://help.example/returns',
  'شكرا لك. الطلب ab-1001 الاثنين',
];

test('the tables are as long as the work package asks', () => {
  assert.ok(INVENTIONS.length >= 60 && GROUNDED.length >= 25);
  assert.equal(new Set(INVENTIONS.map(([text]) => text)).size, INVENTIONS.length);
});

for (const [invented, kinds] of INVENTIONS) {
  test(`an invention is caught: ${JSON.stringify(invented)}`, () => {
    const found = verifyGrounding(invented, evidence()).problems.map(({ kind }) => kind);
    assert.ok(found.length > 0, 'nothing was reported');
    assert.deepEqual(found.filter((kind) => !kinds.split('|').includes(kind)), [], `reported as ${found.join(', ')}`);
  });
}

for (const honest of GROUNDED) {
  test(`an honest answer passes: ${JSON.stringify(honest)}`, () => {
    assert.deepEqual(verifyGrounding(honest, evidence()).problems, []);
  });
}

test('a masked value gives the evidence no number, and a list gives its length only to its own name', () => {
  const held = evidence();
  assert.equal(held.numbers.has('4321'), false);
  assert.equal(held.numbers.has('2'), false);
  assert.deepEqual([held.tokens.has('****4321'), held.negatives.has('18250.4'), held.negatives.has('250.5'), held.days.has('28'), held.numbers.has('28')], [true, true, false, true, false]);
  assert.deepEqual([...(held.counts.get('order') ?? [])], ['2']);
});
