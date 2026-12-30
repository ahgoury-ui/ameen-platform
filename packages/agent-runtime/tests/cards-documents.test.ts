/**
 * What a document says is told with every figure it holds (decision 0077), and a whole card number in it is told to
 * nobody. The rule for documents is narrow: it finds a number written as cards are written, and leaves rate tables,
 * telephone lists, sizes, prices and dates as they stand. Only numbers that card schemes publish for tests are used.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KnowledgePort, ModelRequest, RetrievedPassage } from '@ameen/kernel';
import { documentCards } from '../src/document-cards.js';
import { withoutCardNumbers } from '../src/guards.js';
import { digitRuns } from '../src/text.js';
import { audits, harness } from './harness.js';

/** Published test numbers with the groups their scheme prints them in. */
const TEST_CARDS: readonly (readonly [string, readonly number[]])[] = [
  ['4111111111111111', [4, 4, 4, 4]], ['4242424242424242', [4, 4, 4, 4]], ['5555555555554444', [4, 4, 4, 4]], ['2223003122003222', [4, 4, 4, 4]], ['6011111111111117', [4, 4, 4, 4]],
  ['378282246310005', [4, 6, 5]], ['371449635398431', [4, 6, 5]], ['36227206271667', [4, 6, 4]], ['4222222222222', [4, 4, 5]],
];
const SCRIPTS = ['0123456789', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹'];
const inScript = (text: string, script: string): string => text.replace(/\d/g, (digit) => script[Number(digit)] as string);
const inGroups = (digits: string, shape: readonly number[], sign: string): string => {
  let at = 0;
  return shape.map((size) => digits.slice(at, (at += size))).join(sign);
};
const allDigits = (text: string): string => digitRuns(text).map((run) => run.digits).join('');
/** The signs one number may be parted by. */
const SIGNS = [' ', '-', '.', '\u00a0', '\u2013', '\u0640'];

/** The same figures at every run: a generator with a fixed seed. */
function seeded(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const figure = (next: (below: number) => number, size: number): string => Array.from({ length: size }, (_, at) => String(at === 0 ? 1 + next(9) : next(10))).join('');

/** One honest text of a document, as the reader of documents writes rows and lists. */
function honest(next: (below: number) => number): string {
  const pick = <T>(of: readonly T[]): T => of[next(of.length)] as T;
  const cells = (count: number, size: () => number): string[] => Array.from({ length: count }, () => figure(next, size()));
  const between = pick(['; ', ', ', '\t', ' | ', '  ', '\n', ' … ']);
  const kinds: readonly (() => string)[] = [
    // A table of rates: names of columns with every row, or bare cells.
    () => ['Term', 'Monthly', 'Yearly', 'Deposit', 'Fee', 'Limit'].slice(0, 2 + next(5)).map((name) => `${name}: ${figure(next, 3 + next(4))}${pick(['', '.00', '.50', ' AED', '%'])}`).join('; '),
    () => cells(3 + next(6), () => 4).join(between),
    () => cells(2 + next(7), () => 1 + next(8)).join(between),
    // Five or more figures of four digits in a row, with single spaces: a row of a table, and no card.
    () => cells(5 + next(6), () => 4).join(' '),
    // Four years in a row.
    () => Array.from({ length: 4 }, () => String(1900 + next(300))).join(pick([' ', '-', '.'])),
    // Telephone numbers as they are printed.
    () => Array.from({ length: 2 + next(5) }, () => pick([`+${figure(next, 3)} ${figure(next, 1)} ${figure(next, 3)} ${figure(next, 4)}`, `0${figure(next, 2)} ${figure(next, 3)} ${figure(next, 4)}`, `0${figure(next, 9)}`, `800 ${figure(next, 3)} ${figure(next, 3)}`, `(0${figure(next, 1)}) ${figure(next, 3)}-${figure(next, 4)}`, `00${figure(next, 3)}-${figure(next, 2)}-${figure(next, 7)}`])).join(between),
    // Prices and amounts.
    () => Array.from({ length: 2 + next(5) }, () => `${pick(['AED ', 'USD ', '', 'SAR '])}${figure(next, 1 + next(3))},${figure(next, 3)}.${figure(next, 2)}`).join(between),
    // Sizes, boxes, references and dates.
    () => `${figure(next, 4)} x ${figure(next, 4)} x ${figure(next, 3)} mm, ${figure(next, 2)} kg; P.O. Box ${figure(next, 4 + next(3))}; ref ${figure(next, 6 + next(6))}`,
    () => Array.from({ length: 2 + next(4) }, () => pick([`${1 + next(28)}/${1 + next(12)}/${2020 + next(10)}`, `${2020 + next(10)}-${String(1 + next(12)).padStart(2, '0')}-${String(1 + next(28)).padStart(2, '0')}`, `${1 + next(28)}.${1 + next(12)}.${2020 + next(10)}`, `${String(next(24)).padStart(2, '0')}:${String(next(60)).padStart(2, '0')}`])).join(between),
    () => `Room ${figure(next, 4)} floor ${figure(next, 2)}, open ${figure(next, 2)}:00 to ${figure(next, 2)}:30, call ${figure(next, 4)} or ${figure(next, 4)}`,
    // Figures that share a line with words between them.
    () => cells(4, () => 4).map((cell, at) => `${pick(['from', 'to', 'up to', 'over', 'من', 'إلى'])} ${cell}${at % 2 ? ' AED' : ''}`).join(' '),
  ];
  const text = pick(kinds)();
  return pick([text, text, inScript(text, SCRIPTS[1] as string), inScript(text, SCRIPTS[2] as string), `الأسعار: ${inScript(text, SCRIPTS[1] as string)}`, `Rates – ${text}`]);
}

test('tables of rates, telephone lists, prices, sizes and dates keep every figure, in both languages and all three writings of digits', () => {
  const next = seeded(20261230);
  const changed: string[] = [];
  for (let run = 0; run < 6000; run += 1) {
    const text = honest(next);
    if (withoutCardNumbers(text).text !== text) changed.push(text);
  }
  assert.deepEqual(changed, []);
});

test('a card number written as cards are written is found: together or in the groups of its scheme, with one kind of sign, in every writing of digits, alone and in a sentence', () => {
  let tried = 0;
  for (const [card, shape] of TEST_CARDS) {
    for (const script of [...SCRIPTS, 'mixed']) {
      for (const sign of ['', ...SIGNS]) {
        const written = script === 'mixed' ? [...inGroups(card, shape, sign)].map((char, at) => (/\d/.test(char) ? (SCRIPTS[at % 3] as string)[Number(char)] : char)).join('') : inScript(inGroups(card, shape, sign), script);
        for (const text of [written, `Card ${written}, valid 12/27, code 123`, `Paid with ${written} 123 on 24/12/2026; total: 1,250.00`, `البطاقة: ${written}، الطلب ٧٧٨٨٩٩`, `Slip; ${written}; 120.00`, `x\n${written}\n4500`]) {
          tried += 1;
          const cleaned = withoutCardNumbers(text);
          assert.equal(cleaned.removed, 1, JSON.stringify(text));
          assert.ok(!allDigits(cleaned.text).includes(card), JSON.stringify(cleaned.text));
          assert.equal(cleaned.text, text.replace(written, '[removed]'), 'and nothing beside it');
        }
      }
    }
  }
  assert.ok(tried >= 1000, String(tried));
});

test('what the narrow rule does not take for a card number, stated: parts on several lines or in several cells, two kinds of sign, and digits that fail the check', () => {
  for (const text of ['4111\n1111\n1111\n1111', '4111; 1111; 1111; 1111', '4111, 1111, 1111, 1111', '4111\t1111\t1111\t1111', '4111 | 1111 | 1111 | 1111', '4111 1111-1111 1111', '4111  1111  1111  1111', '4111 1111 1111 1112', '41 11 11 11 11 11 11 11', '4500 4111 1111 1111 1111', '4111 1111 1111 1111 4500', '1999 2000 2001 2006']) {
    assert.deepEqual(documentCards(text), [], JSON.stringify(text));
  }
});

const passage = (id: string, text: string, more: Partial<RetrievedPassage> = {}, title = `About ${id}`): RetrievedPassage => ({ text, score: 0.9, ...more, citation: { id: `knowledge:${id}:v1:0`, kind: 'knowledge', sourceId: id, title, snippet: text.slice(0, 80) } });
const knowledge = (...found: RetrievedPassage[]): KnowledgePort => ({ retrieve: async () => found, covers: async () => true, approvedAnswer: async () => undefined });
const says = (request: ModelRequest) => (request.output?.name === 'passage' ? { structured: { passage: 1 } as never } : { structured: { choice: 'none' } });

test('a table of a document is told with all its figures, and nothing is put on record', async () => {
  const table = 'Room rates 2027 – Standard: 4500; Sea view: 5200; Suite: 6100; Villa: 3900. Call 800 1234 5678 or 04 123 4567. Sizes 1200 x 2000 mm. Seasons 2026 2027 2028 2029.';
  const h = harness({ runtime: { knowledge: knowledge(passage('rates', table)) } });
  const { response } = await h.tell('tell me about the rates of rooms');
  assert.ok(response.text.includes(table), response.text);
  assert.deepEqual(audits(h, 'runtime.guard.result'), []);
});

test('a card number in the text, the heading, the title or the shown part of a passage reaches nobody and is kept nowhere: not the customer, not a model, not the ledger, and no row or event of the store', async () => {
  const [inText, inHeading, inTitle] = ['4111 1111 1111 1111', '5555-5555-5555-4444', '378282246310005'];
  const first = passage('refunds', `Refunds go back to the card that paid, as on the slip ${inText}, order ORD-778899, 120.00 AED.`, { heading: `Slips › ${inHeading}` }, `Refunds ${inTitle}`);
  const second = passage('slips', `A slip shows the card ${inText} and the amount.`, { score: 0.8 });
  const h = harness({ model: says, runtime: { wording: 'model', knowledge: knowledge(first, second) } });
  const { response } = await h.tell('tell me about refunds to a card');
  assert.equal(response.status, 'answered');
  assert.match(response.text, /as on the slip \[removed\], order ORD-778899, 120\.00 AED/);
  assert.ok(h.modelCalls.length > 0, 'a model was asked which passage fits');
  const everywhere = { 'the answer': JSON.stringify(response), 'what a model was given': JSON.stringify(h.modelCalls), 'the ledger': JSON.stringify(h.ledger), 'the store': h.storage.dump() };
  assert.ok(everywhere['the store'].includes('ORD-778899'), 'the store does hold the passage the turn found');
  for (const [where, held] of Object.entries(everywhere)) {
    for (const card of [inText, inHeading, inTitle]) assert.ok(!allDigits(held).includes(allDigits(card)), `${where} holds ${card.slice(0, 4)}…`);
  }
  // The source is still the one that was found: its id and its document are as they came, and only the title lost the number.
  assert.deepEqual(response.citations?.map(({ id, sourceId, title }) => [id, sourceId, title]), [['knowledge:refunds:v1:0', 'refunds', 'Refunds [removed]']]);
  assert.deepEqual(audits(h, 'runtime.guard.result').map(({ data }) => data['category']), ['card_number']);
});
