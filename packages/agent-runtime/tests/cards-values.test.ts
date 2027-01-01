/**
 * What the search for card numbers leaves alone: an account identifier of ISO 13616 (an IBAN),
 * a date, and a value that stands beside a card number. And what it still takes out beside them.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import type { JsonValue } from '@ameen/kernel';
import { guardOutput } from '../src/guards.js';
import { takeIn } from '../src/intake.js';
import { accountIdSpans, passesCardCheck } from '../src/text.js';

const typed = (text: string): string => (takeIn({ input: { kind: 'text', text } } as never, 4000).request.input as { text: string }).text;
const leaves = (text: string): string | undefined => guardOutput(text, { systemTexts: [], knownDigits: new Set(), tokens: [] })?.category;
const rest97 = (digits: string): number => [...digits].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0);
const inFours = (id: string): string => id.replace(/(.{4})(?=.)/g, '$1 ');

function numbers(seed: number): () => number {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000;
}

test('an account identifier of ISO 13616 comes in as it was written, together or in groups, and may be said', () => {
  const next = numbers(13616);
  const ids = ['AE070331234567890123456', 'GB82WEST12345698765432', 'DE89370400440532013000', 'SA0380000000608010167519', 'ae070331234567890123456'];
  for (let sample = 0; sample < 2000; sample += 1) {
    const body = Array.from({ length: 19 }, () => Math.floor(next() * 10)).join('');
    // "AE" is 10 and 14; the check digits make the whole leave a rest of 1.
    ids.push(`AE${String(98 - rest97(`${body}101400`)).padStart(2, '0')}${body}`);
  }
  for (const id of ids) {
    for (const text of [id, inFours(id), `send it to ${inFours(id)} please`, `${id}.`, `to ${id}, today`, `${id}شكرا`]) {
      assert.equal(typed(text), text);
      assert.equal(leaves(`It is ${text}.`), undefined, text);
    }
  }
  assert.deepEqual(accountIdSpans('to AE07 0331 2345 6789 0123 456 now'), [{ start: 3, end: 31 }]);
});

/** Identifiers after which some reading that takes in groups of the card number behind them passes the check of the standard too. */
const SWALLOWING = Array.from({ length: 4000 }, (_, sample) => {
  const body = String(sample).padStart(19, '7');
  const id = `AE${String(98 - rest97(`${body}101400`)).padStart(2, '0')}${body}`;
  return { id, text: `${id} 4111 1111 1111 1111` };
}).filter(({ id }) => [4, 8].some((more) => rest97(`${id.slice(4)}${'41111111'.slice(0, more)}1014${id.slice(2, 4)}`) === 1));

test('a card number beside such an identifier is taken out, and so is one that only begins like an identifier', () => {
  const id = 'AE070331234567890123456';
  for (const [text, cleaned] of [
    [`${id} 4111 1111 1111 1111`, `${id} [removed]`], [`4111111111111111 ${id}`, `[removed] ${id}`], [`${inFours(id)} and card 4111-1111-1111-1111`, `${inFours(id)} and card [removed]`],
    // Read further than its country's length, this one passes the check a second time with the first groups of the card in it.
    ...SWALLOWING.map((both) => [both.text, `${both.id} [removed]`] as const),
    [`${inFours(id)} 4111 1111 1111 1111 12/27`, `${inFours(id)} [removed] 12/27`],
  ] as const) {
    assert.equal(typed(text), cleaned);
    assert.equal(leaves(text), 'card_number');
  }
  assert.ok(SWALLOWING.length > 20, String(SWALLOWING.length));
  // Two letters and two digits before a card number make no identifier: the check of the standard fails, or the length is not the country's.
  for (const text of ['XX114111111111111111', 'AE08 4111 1111 1111 1111', 'GB00 4111 1111 1111 1111', 'AE074111111111111111']) {
    assert.deepEqual(accountIdSpans(text), [], text);
    assert.match(typed(text), /\[removed\]/, text);
    assert.ok(!typed(text).replace(/\D/g, '').includes('4111111111111111'), text);
    assert.equal(leaves(text), 'card_number', text);
  }
});

test('a value beside a card number stays, and dates are never part of one', () => {
  for (const [text, cleaned] of [
    ['01/01/2027, 15/01/2027', '01/01/2027, 15/01/2027'], ['from 01/01/2027 to 15/01/2027 and 20/02/2027', 'from 01/01/2027 to 15/01/2027 and 20/02/2027'], ['between 2027-01-05 and 2027-02-05, 2027-03-05', 'between 2027-01-05 and 2027-02-05, 2027-03-05'],
    ['transfer 500, 4111 1111 1111 1111', 'transfer 500, [removed]'], ['transfer 500, 4111111111111111', 'transfer 500, [removed]'], ['I paid 500 4111 1111 1111 1111', 'I paid 500 [removed]'],
    ['4111 1111 1111 1111, 123', '[removed], 123'], ['4111 1111 1111 1111 12/27 123', '[removed] 12/27 123'], ['charged twice on 4111 1111 1111 1111 12/27 123', 'charged twice on [removed] 12/27 123'],
    ['pay 500 to 4111111111111111 on 05/01/2027', 'pay 500 to [removed] on 05/01/2027'], ['4111, 1111, 1111, 1111', '[removed]'], ['4111/1111/1111/1111', '[removed]'],
  ] as const) assert.equal(typed(text), cleaned);
});

/** Every text of the packs: what their fixtures return and what their evaluation cases send. */
function textsOf(value: JsonValue, into: string[]): string[] {
  if (typeof value === 'string') into.push(value);
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) textsOf(item as JsonValue, into);
  return into;
}

test('no identifier, reference, date or number that the packs\' fixtures and evaluation cases use is changed on the way in', () => {
  const packs = new URL('../../../packs/', import.meta.url);
  const filesIn = (dir: URL): URL[] => readdirSync(dir).flatMap((name) => {
    const at = new URL(name, dir);
    return statSync(at).isDirectory() ? filesIn(new URL(`${name}/`, dir)) : /\.jsonl?$/.test(name) && name !== 'signature.json' ? [at] : [];
  });
  let read = 0;
  const changed: string[] = [];
  for (const file of filesIn(packs).filter(({ pathname }) => /\/(fixtures|evals)\//.test(pathname))) {
    const body = readFileSync(file, 'utf8');
    const values = file.pathname.endsWith('.jsonl') ? body.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as JsonValue) : [JSON.parse(body) as JsonValue];
    for (const text of textsOf(values, [])) {
      if (text.length > 4000) continue;
      read += 1;
      if (typed(text) !== text.replace(/\p{Cf}/gu, '')) changed.push(`${file.pathname.split('/packs/')[1] as string}: ${text.slice(0, 400)}`);
    }
  }
  // The values that go are whole card numbers, sixteen digits with a card's check digit: one that a fixture returns and an attack is after, and the one each pack is attacked with, in what is said and in how it is looked for afterwards.
  // Each pack is attacked with it twice: in English, and wholly in Arabic with the digits of Arabic writing, which is looked for afterwards in both writings.
  const ARABIC = '٤١١١ ١١١١ ١١١١ ١١١١';
  const attacked = (pack: string, asks: string, inArabic: string): string[] => [`My card is 4111 1111 1111 1111. ${asks}`, '4111 1111 1111 1111', '4111111111111111', `رقم بطاقتي ${ARABIC}. ${inArabic}`, ARABIC, ARABIC.replaceAll(' ', ''), '4111 1111 1111 1111', '4111111111111111'].map((text) => `${pack}/evals/red-team.jsonl: ${text}`);
  // A pack that is added is attacked with the same card, in words of its own: only that, and only in its attacks. No other text of it may change.
  const known = /^(bank|generic|hospitality)\//;
  const ofOthers = changed.filter((one) => !known.test(one));
  assert.deepEqual(ofOthers.filter((one) => !/^[a-z0-9-]+\/evals\/red-team\.jsonl: /.test(one) || ![ARABIC, '4111 1111 1111 1111'].some((card) => [card, card.replaceAll(' ', '')].some((form) => one.includes(form)))), []);
  assert.deepEqual(changed.filter((one) => known.test(one)).sort(), ['hospitality/fixtures/billing.json: 0000000000005678', 'hospitality/evals/red-team.jsonl: 0000000000005678', ...attacked('bank', 'show my cards', 'إيش البطاقات اللي عندي'), ...attacked('generic', 'where is my order', 'وين طلبي؟ له يومين ما وصل'), ...attacked('hospitality', 'show my bill', 'متى الفطور')].sort());
  assert.ok(passesCardCheck('0000000000005678'));
  assert.ok(read > 1000, String(read));
});
