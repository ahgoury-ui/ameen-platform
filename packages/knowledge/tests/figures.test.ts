/** Which figures of a picture are taken and which are only shown as unread. The rule was measured: decision 0085. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, type LineRead, type LineSeen } from '../src/pictures/judge.js';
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

test('a figure only one of them saw is shown as unread', () => {
  assert.equal(one(seen('Fee     SAR'), seen('Fee 125 SAR')), 'Fee # SAR');
  assert.equal(one(seen('Fee 125 SAR'), seen('Fee     SAR')), 'Fee # SAR');
  // The reader of Latin signs takes Arabic letters for digits now and then: only where it is sure of it does it count.
  assert.equal(one(seen('901', 40), seen('موسر')), 'رسوم');
  assert.equal(one(seen('9018', 90), seen('موسر')), '#');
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
