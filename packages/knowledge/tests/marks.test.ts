/** A mark before a figure that no reader told of is found in the picture itself. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from '../src/pictures/judge.js';
import type { Line } from '../src/pictures/lines.js';
import { markFinder } from '../src/pictures/marks.js';
import type { Picture } from '../src/pictures/picture.js';
import { seeLine } from '../src/pictures/scan.js';
import type { Sign, SignReader } from '../src/pictures/signs.js';

type Box = readonly [left: number, top: number, right: number, bottom: number, shade?: number];
/** A line of height 40 on paper of shade 180, with ink where the boxes are. Its digits are 12 wide and 24 tall. */
function drawn(boxes: readonly Box[], turn = (shade: number) => shade): { picture: Picture; line: Line } {
  const [width, height] = [200, 40];
  const grey = new Uint8Array(width * height).fill(turn(180));
  for (const [left, top, right, bottom, shade = 40] of boxes) for (let y = top; y < bottom; y += 1) grey.fill(turn(shade), y * width + left, y * width + right);
  return { picture: { width, height, grey }, line: { x: 100, y: 20, cos: 1, sin: 0, from: -100, to: 100, above: -20, below: 20 } };
}
const DIGITS: readonly Box[] = [[100, 8, 112, 32], [116, 8, 128, 32]];
const sign = (text: string, x: number): Sign => ({ sign: text, certainty: 99, x, y: 20 });
const SEEN = [sign('6', 106), sign('3', 122)];
const found = (before: readonly Box[], readers: readonly (readonly Sign[])[] = [SEEN, SEEN], turn?: (shade: number) => number): boolean => {
  const { picture, line } = drawn([...before, ...DIGITS], turn);
  return markFinder(picture, line, readers)(106, 20);
};

test('a point, a comma or a minus that neither reader told of is found, a pale one and one on dark paper too', () => {
  assert.equal(found([[92, 29, 95, 32]]), true, 'a point');
  assert.equal(found([[92, 29, 95, 32, 135]]), true, 'a pale point');
  assert.equal(found([[92, 28, 95, 36]]), true, 'a comma');
  assert.equal(found([[84, 19, 94, 22]]), true, 'a minus');
  assert.equal(found([[92, 29, 95, 32]], [SEEN, SEEN], (shade) => 255 - shade), true, 'on dark paper');
  assert.equal(found([]), false, 'nothing');
});

test('a word before the figure, a line of a table and a mark further away are no mark of the figure', () => {
  assert.equal(found([[80, 8, 92, 32]]), false, 'a letter');
  assert.equal(found([[92, 0, 94, 40]]), false, 'a line of a table');
  assert.equal(found([[74, 29, 77, 32]]), false, 'the point of the sentence before');
});

test('a mark both readers told of is judged by what they told, and one that only one of them told of is not', () => {
  const named = [sign('o', 82), sign('.', 93), ...SEEN];
  assert.equal(found([[92, 29, 95, 32]], [named, named]), false);
  assert.equal(found([[92, 29, 95, 32]], [named, SEEN]), true);
});

test('what is seen of a line is judged with the picture: a figure after a mark no reader told of is unread, in a line with Arabic too', async () => {
  const kindsOf = async (before: readonly Box[], arabicSign: string): Promise<readonly (readonly [string, string])[]> => {
    const { picture, line } = drawn([...before, ...DIGITS]);
    // Readers that see the same two digits wherever a piece holds them, and no mark. The other one sees a letter as well.
    const reader = (more: readonly Sign[]): SignReader => async (_picture, { x, cos, from, to }) => [...more, ...SEEN].filter((one) => (one.x - x) * cos >= from && (one.x - x) * cos <= to);
    const seen = await seeLine(picture, line, reader([]), reader(arabicSign === '' ? [] : [sign(arabicSign, 20)]));
    return judge([seen], true).flatMap(({ parts }) => parts.filter(({ figure }) => figure).map(({ kind, text }) => [kind, text] as const));
  };
  for (const other of ['', 'م']) {
    assert.deepEqual(await kindsOf([], other), [['figure', '63']], `no mark ${other}`);
    assert.deepEqual(await kindsOf([[92, 29, 95, 32, 135]], other), [['unread', '']], `a pale point ${other}`);
  }
});
