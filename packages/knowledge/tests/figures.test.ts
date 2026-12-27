/** Which figures of a picture are taken and which are only shown as unread. The rule was measured: decision 0085. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, type LineRead, type LineSeen } from '../src/pictures/judge.js';
import { checkScan } from '../src/pictures/port.js';
import type { Sign } from '../src/pictures/signs.js';

/** Signs of one width in a line of height 40, as they are seen from the left. */
const seen = (text: string, certainty = 99, from = 0): Sign[] => [...text].map((sign, at) => ({ sign, certainty, x: from + at * 11, y: 0 }));
const line = (latin: readonly Sign[], arabic: readonly Sign[] = latin, y = 0): LineSeen => ({ height: 40, y, from: 0, to: 1000, latin: latin.map((sign) => ({ ...sign, y })), arabic: arabic.map((sign) => ({ ...sign, y })) });
const told = ({ parts }: LineRead): string => parts.map(({ kind, text, figure }) => (kind === 'unread' ? (figure ? '#' : '?') : kind === 'figure' ? `[${text}]` : text)).join(' ');
const one = (latin: readonly Sign[], arabic?: readonly Sign[], on = true): string => told(judge([line(latin, arabic)], on)[0] as LineRead);

test('a figure is taken where both readers read the same with certainty, and else it is unread and its guess is told to nobody', () => {
  assert.equal(one(seen('Fee 1,250.00 SAR')), 'Fee [1,250.00] SAR');
  assert.equal(one(seen('Fee 1,250.00 SAR'), seen('Fee 1,260.00 SAR')), 'Fee # SAR');
  assert.equal(one(seen('Fee 1,250.00 SAR', 100), seen('Fee 1,250.00 SAR', 79.9)), 'Fee # SAR');
  assert.equal(one(seen('Fee 1,250.00 SAR', 100), seen('Fee 1,250.00 SAR', 80)), 'Fee [1,250.00] SAR');
  // A separator or a sign is a part of the figure.
  for (const [first, second] of [['5.250', '5,250'], ['2.5%', '2.5'], ['-300', '300'], ['$40', '40'], ['7O', '70']] as const) assert.equal(one(seen(first), seen(second)), '#', `${first} ${second}`);
  assert.equal(JSON.stringify(judge([line(seen('9,999'), seen('9,998'))], true)).includes('999'), false);
});

test('a figure with another one right beside it may be half of one', () => {
  assert.equal(one(seen('5,201 79')), '# #');
  assert.equal(one([...seen('5,201 '), ...seen('79', 99, 200)]), '[5,201] [79]');
  // Also where the other half was found as a line of its own.
  const apart = judge([line(seen('5,201')), line(seen('79', 99, 66), undefined, 3)], true).map(told);
  assert.deepEqual(apart, ['#', '#']);
  assert.equal(told(judge([line(seen('5,201')), line(seen('79', 99, 66), undefined, 60)], true)[0] as LineRead), '[5,201]', 'a line below is another line');
});

test('a mark right before a figure is a part of it: with a minus or a currency it is told, with any other it is unread', () => {
  for (const text of ['.63', '.28', '.00', ',5', '/5', '–5', "'95", '(5', '#7', '<5', '±5', '+5', '-.5', '$.63', '٫5']) assert.equal(one(seen(text)), '#', text);
  for (const text of ['-30.00', '−30.00', '-2,000', '$40', '-$40', '$-40', '€1.50']) assert.equal(one(seen(text)), `[${text}]`, text);
  // Where one of them saw no mark, or was not sure of it, nobody knows whether it is there.
  for (const text of ['-30.00', '$40', '.63']) {
    assert.equal(one(seen(text), seen(` ${text.slice(1)}`)), '#', text);
    assert.equal(one(seen(` ${text.slice(1)}`), seen(text)), '#', text);
    assert.equal(one(seen(text), [...seen(text.slice(0, 1), 79), ...seen(text.slice(1), 99, 11)]), '#', text);
  }
  // Nor where it stands a little apart from the figure, for either of them.
  for (const text of ['. 63', '- 30.00', '$ 40']) {
    assert.match(one(seen(text)), /#$/, text);
    assert.match(one(seen(text), seen(`  ${text.slice(2)}`)), /#$/, text);
    assert.match(one(seen(`  ${text.slice(2)}`), seen(text)), /#$/, text);
  }
});

test('a figure with a mark in the picture that not both told of is unread', () => {
  const asked: number[] = [];
  const [read] = judge([{ ...line(seen('Fee 63')), hasMarkBefore: (x) => (asked.push(x), true) }], true);
  assert.deepEqual([told(read as LineRead), asked], ['Fee #', [44]]);
});

test('a mark behind a figure is left out only where both saw the same one with certainty', () => {
  assert.equal(one(seen('It costs 63.')), 'It costs [63]');
  assert.equal(one(seen('It costs 63.'), seen('It costs 63')), 'It costs #');
  assert.equal(one(seen('It costs 63'), seen('It costs 63.')), 'It costs #');
  assert.equal(one(seen('It costs 63.'), seen('It costs 63,')), 'It costs #');
  assert.equal(one(seen('63.'), [...seen('63'), ...seen('.', 79, 22)]), '#');
});

test('a figure only one of them saw is shown as unread', () => {
  assert.equal(one(seen('Fee     SAR'), seen('Fee 125 SAR')), 'Fee # SAR');
  assert.equal(one(seen('Fee 125 SAR'), seen('Fee     SAR')), 'Fee # SAR');
  // The reader of Latin signs takes Arabic letters for digits now and then: only where it is sure of it does it count.
  assert.equal(one(seen('901', 40), seen('موسر')), 'رسوم');
  assert.equal(one(seen('9018', 90), seen('موسر')), '#');
});

test('whatever stands for a number is a figure and never a word', () => {
  for (const text of ['²', '½', '①', 'Ⅷ', '3½', 'Ⅷth', '٣', '५']) assert.equal(one(seen(text)), '#', text);
  assert.equal(one(seen('25m²')), '[25m²]');
});

test('digits of Arabic writing are never taken, and a page that is full of them gives no figure at all', () => {
  assert.equal(one(seen('125'), seen('١٢٥')), '#');
  assert.equal(one(seen('9'), seen('٩')), '#');
  const page = judge([line(seen('901')), line(seen('9'), seen('٩'), 100), line(seen('17'), seen('٧١'), 200)], true).map(told);
  assert.deepEqual(page, ['#', '#', '#']);
});

test('Arabic is read from right to left, its figures and Latin words from left to right', () => {
  assert.equal(one(seen('SAR 250         '), seen('SAR 250 موسرلا')), 'الرسوم [250] SAR');
  assert.equal(one(seen('Room Service 3 Extra '), seen('Room Service 3 Extra موسر')), 'رسوم Room Service [3] Extra');
  assert.equal(one(seen('     250 '), seen('لاير 250 موسرلا')), 'الرسوم [250] ريال');
  assert.equal(one(seen('     250'), seen('لاير 250موسرلا')), 'الرسوم [250] ريال');
});

test('where only English is switched on, a line of Arabic is unread as a whole', () => {
  assert.equal(one(seen('SAR 250         '), seen('SAR 250 موسرلا'), false), '#');
  assert.equal(one(seen('9'), seen('٩'), false), '#');
  assert.equal(one(seen('Fee 250'), undefined, false), 'Fee [250]');
});

test('a word that was not read with certainty is unread', () => {
  assert.equal(one(seen('Monthly', 69)), '?');
  assert.equal(one(seen('Monthly', 70)), 'Monthly');
});

test('what the process answers is not trusted: only figures, words and places the rule could have given are let in', () => {
  const part = { kind: 'word', text: 'Fee', certainty: 90, figure: false, from: 1, to: 9 };
  const figure = { kind: 'figure', text: '-30.00', certainty: 80, figure: true, from: 10, to: 20 };
  const SHOWN = { wide: 2, high: 1, shades: 'AA==' };
  const scan = (parts: readonly unknown[], over: object = {}, line: object = {}): unknown => ({ width: 100, height: 50, shown: SHOWN, lines: [{ row: 0, box: [0, 0, 90, 40], rightToLeft: false, parts, ...line }], ...over });
  assert.equal(checkScan(scan([part, figure])).lines[0]?.parts.length, 2);
  const wrong: readonly unknown[] = [
    scan([{ ...figure, certainty: 79 }]), scan([{ ...figure, figure: false }]), scan([{ ...figure, text: '.63' }]), scan([{ ...figure, text: 'many' }]), scan([{ ...figure, text: '٦٣' }]), scan([{ ...figure, text: '6 3' }]),
    scan([{ ...part, text: 'Fee5' }]), ...['²', '½', '①', 'Ⅷ'].map((text) => scan([{ ...part, text }])), scan([{ ...part, certainty: 69 }]), scan([{ ...part, text: '' }]), scan([{ ...part, text: 'a\u200bb' }]), scan([{ ...part, text: 'x'.repeat(201) }]), scan([{ ...part, more: 1 }]), scan([{ ...part, to: 1e9 }]),
    scan([{ ...part, kind: 'unread' }]), scan([]), scan([part], { width: 0 }), scan([part], { lines: [] }), scan([part], { more: 1 }), scan([part], {}, { box: [0, 0, 101, 40] }), null, 'text', { refused: 'SECRET' },
    scan([part], {}, { row: -1 }), scan([part], { shown: undefined }), scan([part], { shown: { ...SHOWN, shades: 'AAA=' } }), scan([part], { shown: { ...SHOWN, shades: '<b>=' } }), scan([part], { shown: { wide: 60, high: 1, shades: Buffer.alloc(30).toString('base64') } }), scan([part], { shown: { wide: 1700, high: 850, shades: 'A' } }), scan([part], { shown: { ...SHOWN, more: 1 } }),
  ];
  for (const answer of wrong) assert.throws(() => checkScan(answer), (error: { details?: { reason?: string } }) => error.details?.reason === 'reading_failed', JSON.stringify(answer));
  assert.throws(() => checkScan({ refused: 'picture_unclear' }), (error: { details?: { reason?: string } }) => error.details?.reason === 'picture_unclear');
});
