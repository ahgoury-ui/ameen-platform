/** The spoken form of an answer, held against what is written, and the few words by which somebody asks for more of it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TurnResponse } from '@ameen/kernel';
import { MOST_AT_ONCE, allVoiceWords, figuresOf, saysGoOn, spokenLine, spokenOf } from '../src/index.js';
import { MASKS, inTime } from '../../../tools/tests/in-time.js';

const answer = (text: string, more: Partial<TurnResponse> = {}): TurnResponse => ({
  tenantId: 'demo-bank', sessionId: 's', turnId: 't', status: 'answered', locale: 'en', text, ui: [], citations: [], receiptIds: [], strategyLevel: 'L1',
  timings: { startedAt: '', finishedAt: '', durationMs: 0 }, ...more,
} as TurnResponse);

test('what stands around a figure changes, and the figure does not', () => {
  const rows: readonly (readonly [string, string, string])[] = [
    ['Total: SAR 1,250.00', 'en', 'Total: 1250 Saudi riyals.'],
    ['Total: 1,250.50 AED', 'en', 'Total: 1250.50 UAE dirhams.'],
    ['Balance: SAR -20.00', 'en', 'Balance: -20 Saudi riyals.'],
    ['المبلغ: SAR 1,250.00', 'ar', 'المبلغ: 1250 ريال سعودي.'],
    ['Expected: 2026-12-28', 'en', 'Expected: 28 December 2026.'],
    ['موعد: 2026-01-05', 'ar', 'موعد: 5 يناير 2026.'],
    ['At: 2026-12-28T14:30:00.000Z', 'en', 'At: 28 December 2026, 14:30 UTC.'],
    ['At: 2026-12-28T14:30:15+04:00', 'en', 'At: 28 December 2026, 14:30:15 UTC +04:00.'],
    ['Card number: ****4321', 'en', 'Card number: ending in 4 3 2 1.'],
    ['Card: **** **** **** 0021', 'en', 'Card: ending in 0 0 2 1.'],
    ['Card: ****-****-4321', 'en', 'Card: ending in 4 3 2 1.'],
    ['Card: ●●●● •••• 4321, paid', 'en', 'Card: ending in 4 3 2 1, paid.'],
    ['Card: XXXX XXXX XXXX 4321', 'en', 'Card: ending in 4 3 2 1.'],
    ['Card: xxxxx4321', 'en', 'Card: ending in 4 3 2 1.'],
    ['Card: **xx-4321', 'en', 'Card: ending in 4 3 2 1.'],
    // One cross is no sign for a hidden figure, and neither is half of a sum.
    ['Card: **x4321', 'en', 'Card: **X 4 3 2 1.'],
    ['** 99.50', 'en', '** 99.50.'],
    ['Size xxx 12', 'en', 'Size xxx 12.'],
    ['Code **xxab123', 'en', 'Code **xxab 1 2 3.'],
    ['البطاقة: ****4321', 'ar', 'البطاقة: ينتهي بـ 4 3 2 1.'],
    ['Order: DS-20417', 'en', 'Order: D S, 2 0 4 1 7.'],
    ['- id ab-1001, state shipped', 'en', 'id A B, 1 0 0 1, state shipped.'],
    ['Reference: 0012345678', 'en', 'Reference: 0 0 1 2 3 4 5 6 7 8.'],
    ['Stock: 12,000', 'en', 'Stock: 12000.'],
    ['1. Late delivery', 'en', '1: Late delivery.'],
    ['See https://demo.example/a/2026?x=12 for more.', 'en', 'See the link in the chat for more.'],
    ['Open 09:00 to 18:00, 7 days, room A4, 5th floor, 24h', 'en', 'Open 09:00 to 18:00, 7 days, room A4, 5th floor, 24h.'],
    ['ALL 5 of them', 'en', 'ALL 5 of them.'],
    // A word in capitals beside a count is no currency, and a sum of a range is said as one.
    ['TRY 3 times', 'en', 'TRY 3 times.'],
    ['TRY 1,000 times', 'en', 'TRY 1000 times.'],
    ['24 CAD drawings', 'en', '24 CAD drawings.'],
    ['24,000 CAD drawings', 'en', '24000 CAD drawings.'],
    ['Fee: AED 500', 'en', 'Fee: AED 500.'],
    ['USD 5-10', 'en', 'USD 5-10.'],
    ['USD 5.00-10.00', 'en', '5 to 10 US dollars.'],
    ['1,000.50 – 2,000.00 AED', 'en', '1000.50 to 2000 UAE dirhams.'],
    ['من SAR 5.00-10.00', 'ar', 'من 5 إلى 10 ريال سعودي.'],
    ['AED 5.00-AED 10.00', 'en', '5 to 10 UAE dirhams.'],
    ['5.00 AED – 10.00 AED', 'en', '5 to 10 UAE dirhams.'],
    ['AED 5.00-USD 10.00', 'en', '5 UAE dirhams-10 US dollars.'],
    // From more to less is no range: it is said as it stands.
    ['SAR 10.00-5.00', 'en', 'SAR 10.00-5.00.'],
    ['USD 5.00-10', 'en', 'USD 5.00-10.'],
    ['Rate: USD 5.123', 'en', 'Rate: USD 5.123.'],
    ['Price: KWD 5.250', 'en', 'Price: 5.250 Kuwaiti dinars.'],
    ['Price: JPY 5,000', 'en', 'Price: 5000 Japanese yen.'],
    ['JPY 3 times', 'en', 'JPY 3 times.'],
    ['Which order?', 'en', 'Which order?'],
    ['Wrong date 2026-13-45', 'en', 'Wrong date 2026-13-45.'],
  ];
  for (const [written, locale, spoken] of rows) {
    assert.equal(spokenLine(written, locale), spoken);
    assert.deepEqual(figuresOf(spoken), figuresOf(written.replace(/^1\. /, '1 ')), written);
  }
});

test('a line of nothing but signs that hide a number is done at once, in an answer too, and what stands behind it is said', () => {
  for (const signs of MASKS) {
    assert.match(inTime(() => spokenLine(`${signs} 99.50`, 'en')), /99\.50\.$/, signs.slice(0, 8));
    const groups = signs.split(/[ -]/);
    const hides = /^(?:[*•●]{2}|[xX]{4})/.test(signs) && groups[0] !== '**x' && groups.every((one) => one.length > 1);
    const card = inTime(() => spokenLine(`Card: ${signs} 0021`, 'en'));
    if (hides) assert.equal(card, 'Card: ending in 0 0 2 1.', signs.slice(0, 8));
    else assert.match(card, /0021\.$|ending in 0 0 2 1\.$/, signs.slice(0, 8));
    assert.ok(inTime(() => spokenLine(signs, 'en')).length > 0);
    assert.match(inTime(() => spokenOf(answer(`I heard: “${signs}”.\nIt costs 99.50`))).parts.join(' '), /99\.50\.$/);
  }
});

test('what else a line can be full of is done at once: sums, dates, names, zeros and points; a number with endless decimals is said as it is written', () => {
  const own = new Set(['AED']);
  for (const part of ['1 AED ', '1AED-', '1-1-', '2026-12-28 ', 'aa-', 'a1-', '1,111', '1 – ', '0', '1.0', '1 1 ', 'http://a ', '\u200b*', '. ', ')', 'x-', 'AED .0']) {
    for (const end of ['', 'ع', '1', '.5', '-']) assert.ok(inTime(() => spokenLine(`${part.repeat(16_000 / part.length)}${end}`, 'en', 'link', own)).length > 0, part);
  }
  const decimals = `1.${'0'.repeat(150)}1`;
  assert.equal(spokenLine(`AED ${decimals}`, 'en', 'link', own), `AED ${decimals}.`);
  assert.deepEqual(['1.50', '2.000', '1.05', '10', '1.2.0', '1.20,00'].flatMap(figuresOf), ['1.5', '2', '1.05', '10', '1.2', '1.20,00']);
});

test('beside the currency of the tenant\'s own packs every number is a sum, in both languages; every other code stays strict', () => {
  const own = new Set(['AED', 'ALL']);
  const rows: readonly (readonly [string, string, string])[] = [
    ['Rooms from 60 AED a night', 'en', 'Rooms from 60 UAE dirhams a night.'],
    ['Fee: AED 300', 'en', 'Fee: 300 UAE dirhams.'],
    ['Fee: AED 1,300.5', 'en', 'Fee: 1300.5 UAE dirhams.'],
    ['الرسوم: AED 300', 'ar', 'الرسوم: 300 درهم إماراتي.'],
    ['AED 5-10', 'en', '5 to 10 UAE dirhams.'],
    ['AED 10-AED 5', 'en', 'AED 10-AED 5.'],
    ['Voucher AED 0075', 'en', 'Voucher AED 0075.'],
    ['Fee: SAR 300', 'en', 'Fee: SAR 300.'],
    ['ALL 5 of them', 'en', 'ALL 5 of them.'],
  ];
  for (const [written, locale, spoken] of rows) {
    assert.equal(spokenLine(written, locale, 'link', own), spoken);
    assert.deepEqual(figuresOf(spoken), figuresOf(written), written);
  }
  assert.match(spokenOf(answer('Fee: AED 300'), 'telephone', own).parts[0] ?? '', /300 UAE dirhams/);
});

test('a sum with more digits than anybody says is read as it is written', () => {
  const odd = `SAR 1.${'5'.repeat(120)}`;
  assert.equal(spokenLine(odd, 'en'), `${odd}.`);
});

test('the reader of figures knows nothing of how they are said, and tells one from another', () => {
  assert.deepEqual(figuresOf('SAR 1,250.00 on 2026-12-28 at 14:30:00 for DS-20417, ١٢٫٥'), ['1250', '2026-12-28', '14:30', '20417', '12.5']);
  assert.deepEqual(figuresOf('1250 riyals on 28 December 2026 at 14:30 for D S, 2 0 4 1 7, 12.5'), ['1250', '2026-12-28', '14:30', '20417', '12.5']);
  for (const [a, b] of [['1,250.00', '1,205.00'], ['12.50', '1250'], ['2026-12-28', '2026-11-28'], ['DS-20417', 'D S, 2 0 4 1'], ['14:30', '14:03'], ['5 and 6', '6 and 5']] as const) assert.notDeepEqual(figuresOf(a), figuresOf(b), a);
});

test('a line whose figures would not be the same is said as it is written', () => {
  // Spelled, the first would run into the 5 after it; as a sum, the second would lose its zeros.
  for (const line of ['Order 20417 5 items', 'Voucher AED 0075.00']) assert.equal(spokenLine(line, 'en'), `${line}.`);
  // Three groups in one that no rule reads right are left alone, whatever they become.
  for (const odd of ['1.2.3.4 is no number', 'SAR 1,25.0', 'v2,3,4', 'AB12-3456-X7 and 12,34,567']) {
    const spoken = spokenLine(odd, 'en');
    assert.deepEqual(figuresOf(spoken), figuresOf(odd), odd);
  }
});

test('choices are said as something to say, a card only where the answer does not say it, sources by name; no layout and no address', () => {
  const question = 'Which order?';
  const actions = ['ab-1001', 'ab-1002'].map((value, index) => ({ id: `choice-${index + 1}`, label: value, kind: 'reply' as const, value: { slot: 'order', value } }));
  const { parts, whole } = spokenOf(answer(question, {
    status: 'needs_input', ui: [{ component: 'slot_select', version: 1, props: {}, fallbackText: `${question}\n1. ab-1001\n2. ab-1002`, actions: [...actions, { id: 'cancel', label: 'Cancel', kind: 'cancel', value: { cancel: true } }] }],
    citations: [{ id: 'c', kind: 'document', sourceId: 'd', title: 'Returns', uri: 'https://demo.example/returns' }, { id: 'r', kind: 'action_result', sourceId: 'r', title: 'Orders' }] as unknown as TurnResponse['citations'],
  }));
  assert.equal(whole, true);
  assert.deepEqual(parts, ['Which order?\nThis is from: Returns.\nYou can say: A B, 1 0 0 1; A B, 1 0 0 2.']);
});

test('a long answer comes in parts and all of it; a question is said as one', () => {
  const long = Array.from({ length: 40 }, (_none, index) => `Order AB-${1000 + index}: SAR ${index + 1},000.00 on 2026-12-${String((index % 28) + 1).padStart(2, '0')}`).join('\n');
  const { parts, whole } = spokenOf(answer(long));
  assert.ok(parts.length > 1 && !whole);
  assert.ok(parts.every((part) => part.length <= MOST_AT_ONCE));
  assert.deepEqual(figuresOf(parts.join('\n')), figuresOf(long));
  assert.equal(spokenOf(answer(long, { status: 'needs_confirmation' })).whole, true);
  const summary = { component: 'confirmation', version: 1, props: {}, fallbackText: 'Pay SAR 1,250.00 to AB-1001', actions: [] } as unknown as NonNullable<TurnResponse['confirmation']>['summary'];
  assert.match(spokenOf(answer('Please confirm.', { status: 'needs_confirmation', confirmation: { token: 't', actionId: 'a', expiresAt: '', summary } as unknown as NonNullable<TurnResponse['confirmation']> })).parts.join(), /Pay 1250 Saudi riyals to A B, 1 0 0 1/, 'what is confirmed is said, also where only the summary says it');
});

test('what a person wrote is not said by the assistant, and what goes to one is not answered', () => {
  const handoff = { state: 'taken', messages: [{ id: 'm.1', at: '', from: 'person', name: 'Help', text: 'I have your order in my hand' }] } as const;
  const with_person = spokenOf(answer('', { status: 'with_person', handoff }));
  assert.match(with_person.parts.join(), /given to the person who answers you/);
  assert.equal(JSON.stringify([with_person, spokenOf(answer('Hello.', { handoff }))]).includes('in my hand'), false);
});

test('somebody asks for the rest in their own words, and only then', () => {
  for (const text of ['go on', 'Go on, please.', 'more', 'تابع', 'أكمل من فضلك', 'المزيد']) assert.equal(saysGoOn(text), true, text);
  for (const text of ['go on holiday', 'one more order', 'yes', 'no more']) assert.equal(saysGoOn(text), false, text);
});

test('every sentence of the voice is there in both languages and holds no figure', () => {
  const all = allVoiceWords();
  assert.ok(all.length >= 18 && all.every((text) => text.trim() !== '' && figuresOf(text).length === 0));
});
