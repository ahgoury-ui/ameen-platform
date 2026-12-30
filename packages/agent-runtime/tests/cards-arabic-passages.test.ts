/**
 * Card numbers as they are written in Arabic, and card numbers that stand in a document or in the
 * text read from a picture. Only numbers that card schemes publish for tests are used here.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KnowledgePort, ModelRequest } from '@ameen/kernel';
import { guardOutput } from '../src/guards.js';
import { takeIn } from '../src/intake.js';
import { digitRuns } from '../src/text.js';
import { audits, harness } from './harness.js';

/** Published test numbers, by scheme. None is the number of anybody's card. */
const TEST_CARDS = ['4111111111111111', '4242424242424242', '5555555555554444', '378282246310005', '6011111111111117'];
const typed = (text: string): string => (takeIn({ input: { kind: 'text', text } } as never, 4000).request.input as { text: string }).text;
const leaves = (text: string): string | undefined => guardOutput(text, { systemTexts: [], knownDigits: new Set(), tokens: [] })?.category;
const allDigits = (text: string): string => digitRuns(text).map((run) => run.digits).join('');

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';
const inScript = (digits: string, script: string): string => [...digits].map((digit) => script[Number(digit)] as string).join('');
const groups = (digits: string, between: string): string => (digits.match(/.{1,4}/g) ?? []).join(between);

/** Between the groups of a number as Arabic is typed: a space, the Arabic comma, the signs for thousands and decimals, the stretching line, a dash, and marks of direction. */
const BETWEEN = [' ', '', '،', '، ', '\u066C', '\u066B', '\u0640', ' \u0640 ', '-', '\u200F ', ' \u200E', '\u00A0'];

test('a card number written with Arabic digits, with Persian digits or with both and Latin ones is taken out on the way in and stopped on the way out, however its groups are parted', () => {
  let tried = 0;
  for (const card of TEST_CARDS) {
    const mixed = [...card].map((digit, index) => (index % 3 === 0 ? digit : index % 3 === 1 ? (ARABIC_INDIC[Number(digit)] as string) : (PERSIAN[Number(digit)] as string))).join('');
    for (const written of [inScript(card, ARABIC_INDIC), inScript(card, PERSIAN), mixed]) {
      for (const between of BETWEEN) {
        for (const text of [groups(written, between), `بطاقتي رقم ${groups(written, between)} وتم الخصم مرتين`, `رقم البطاقة: ${groups(written, between)}، تنتهي ١٢/٢٧`]) {
          tried += 1;
          const cleaned = typed(text);
          assert.ok(!allDigits(cleaned).includes(card), `${JSON.stringify(text)} came in as ${JSON.stringify(cleaned)}`);
          assert.match(cleaned, /\[removed\]/, text);
          assert.equal(leaves(text), 'card_number', `${JSON.stringify(text)} would leave in an answer`);
        }
      }
    }
  }
  assert.ok(tried >= 500, String(tried));
});

test('what is no card number stays as it was written in Arabic: an order number, a telephone number, an amount, a date, an account identifier', () => {
  for (const text of ['طلبي رقم ٧٧٨٨٩٩ لم يصل', 'اتصلوا بي على ٠٥٠ ١٢٣ ٤٥٦٧', 'دفعت ١٬٢٥٠٫٥٠ درهم يوم ٢٤/١٢/٢٠٢٦', 'رقم الطلب ORD-20261224-0017', 'الحساب AE07 0331 2345 6789 0123 456', 'الفاتورة ١٢٣٤٥٦٧٨٩٠١٢ بتاريخ ٢٠٢٦-١٢-٢٤']) {
    assert.equal(typed(text), text);
    assert.equal(leaves(text), undefined, text);
  }
});

const passage = (id: string, text: string, score = 0.9) => ({ text, score, citation: { id: `knowledge:${id}:v1:0`, kind: 'knowledge' as const, sourceId: id, title: `About ${id}` } });
const knowledge = (...found: ReturnType<typeof passage>[]): KnowledgePort => ({ retrieve: async () => found, covers: async () => true, approvedAnswer: async () => undefined });
const QUESTION = 'tell me about refunds to a card';

for (const [where, card] of [['a document', '4111 1111 1111 1111'], ['the text read from a picture', '٥٥٥٥ ٥٥٥٥ ٥٥٥٥ ٤٤٤٤'], ['a document, in the groups of its scheme', '3782-822463-10005']] as const) {
  test(`a card number that stands in ${where} is not quoted to the customer and is given to no model, and that is put on record`, async () => {
    const text = `Refunds go back to the card that paid. Example of a slip: card ${card}, order ORD-778899, 120.00 AED on 24/12/2026.`;
    const says = (request: ModelRequest) => (request.output?.name === 'passage' ? { structured: { passage: 1 } as never } : { structured: { choice: 'none' } });
    const h = harness({ model: says, runtime: { wording: 'model', knowledge: knowledge(passage('refunds', text), passage('slips', `A slip shows the card ${card} and the amount.`, 0.8)) } });
    const { response } = await h.tell(QUESTION);
    const digits = allDigits(card);
    assert.ok(TEST_CARDS.includes(digits));
    assert.ok(!allDigits(response.text).includes(digits), response.text);
    assert.match(response.text, /card \[removed\], order ORD-778899, 120\.00 AED on 24\/12\/2026/, 'the rest of the passage is told as it is');
    assert.equal(response.status, 'answered');
    assert.ok(h.modelCalls.length > 0, 'a model was asked which passage fits');
    assert.ok(!allDigits(JSON.stringify(h.modelCalls)).includes(digits), 'and was given neither passage with the number');
    assert.deepEqual(audits(h, 'runtime.guard.result').map(({ data }) => data['category']), ['card_number']);
    assert.ok(!allDigits(JSON.stringify(h.ledger)).includes(digits), 'the record names what was found and not the number');
  });
}

test('a passage without a card number is told as it stands, and nothing is put on record', async () => {
  const text = 'Refunds take 5 to 7 working days. Call 800 123 4567, quote order ORD-778899 or account AE07 0331 2345 6789 0123 456.';
  const h = harness({ runtime: { knowledge: knowledge(passage('refunds', text)) } });
  const { response } = await h.tell(QUESTION);
  assert.ok(response.text.includes(text), response.text);
  assert.deepEqual(audits(h, 'runtime.guard.result'), []);
});
