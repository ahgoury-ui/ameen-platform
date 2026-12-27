/** Pages of a PDF that are one picture, how the lines of a picture are put into rows, and the picture a person is shown. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Line } from '../src/pictures/lines.js';
import { pageOf } from '../src/pictures/page.js';
import { readPng } from '../src/pictures/png.js';
import { rowsOf } from '../src/pictures/rows.js';
import { pngOf, shownOf } from '../src/pictures/shown.js';
import { line as textLine, pdf, type PdfOptions } from './make-pdf.js';
import { makeJpeg } from './make-pictures.js';

const image = (width: number, height: number, bytes: Uint8Array, colours = '/DeviceGray', bits = 8, more = ''): string =>
  `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${colours} /BitsPerComponent ${bits} /Length ${bytes.length} ${more} >>\nstream\n${Buffer.from(bytes).toString('latin1')}\nendstream`;
/** Black at the left above, and a shade in each other corner: which way up it is can be seen. */
const CORNERS = Uint8Array.from([0, 85, 170, 255]);
const WHOLE = 'q 600 0 0 800 0 0 cm /I Do Q\n';
const page = async (content: string, objects: readonly string[] = [image(2, 2, CORNERS)], more: PdfOptions = {}) => {
  const { width, height, grey } = await pageOf(pdf([content], { ...more, objects, resources: `/XObject << /I 10 0 R ${objects.length > 1 ? '/J 11 0 R' : ''} >> ${more.resources ?? ''}` }), 1);
  return { width, height, grey: [...grey] };
};
const refuses = (what: string, content: string, objects?: readonly string[], more?: PdfOptions, reason = 'picture_form'): Promise<void> =>
  assert.rejects(page(content, objects, more), (error: { details?: { reason?: string } }) => (assert.equal(error.details?.reason, reason, `${what}: ${String(error)}`), true));

test('a page that is one picture gives its shades, whatever its colours and however it is packed', async () => {
  assert.deepEqual(await page(WHOLE), { width: 2, height: 2, grey: [0, 85, 170, 255] });
  assert.deepEqual((await page(WHOLE, [image(10, 1, Uint8Array.from([0b10101010, 0b11000000]), '/DeviceGray', 1)])).grey, [255, 0, 255, 0, 255, 0, 255, 0, 255, 255]);
  assert.deepEqual((await page(WHOLE, [image(3, 1, Uint8Array.from([255, 255, 255, 0, 0, 0, 255, 0, 0]), '/DeviceRGB')])).grey, [255, 0, 77]);
  const jpeg = await page(WHOLE, [image(16, 8, makeJpeg(16, 8, [40, 200]), '/DeviceGray', 8, '/Filter /DCTDecode')]);
  assert.deepEqual([jpeg.width, jpeg.height, jpeg.grey[0], jpeg.grey[15]], [16, 8, 40, 200]);
});

test('it is turned the way the page shows it', async () => {
  const shown: readonly (readonly [string, readonly number[], PdfOptions?])[] = [
    ['q -600 0 0 -800 600 800 cm /I Do Q', [255, 170, 85, 0]], ['q -600 0 0 800 600 0 cm /I Do Q', [85, 0, 255, 170]], ['q 600 0 0 -800 0 800 cm /I Do Q', [170, 255, 0, 85]],
    ['q 0 -800 600 0 0 800 cm /I Do Q', [170, 0, 255, 85]], ['q 0 800 -600 0 600 0 cm /I Do Q', [85, 255, 0, 170]], [WHOLE, [170, 0, 255, 85], { page: '/Rotate 90' }], [WHOLE, [255, 170, 85, 0], { page: '/Rotate 180' }],
  ];
  for (const [content, grey, more] of shown) assert.deepEqual((await page(content, undefined, more)).grey, grey, content);
});

test('what programs that scan put around the picture changes nothing: a box of the page, a layer of text nobody sees', async () => {
  const usual = `/P << /MCID 0 >> BDC q 0 0 600 800 re W n 600 0 0 800 0 0 cm /I Do Q EMC\nBT 3 Tr /F 11 Tf 50 700 Td (text read by another program) Tj ET\n`;
  assert.deepEqual((await page(usual)).grey, [...CORNERS]);
});

test('a page on which anything else is painted, or a part of the picture is cut away or faint, is not read: what a person cannot see would be told', async () => {
  await refuses('a black bar', `${WHOLE}0 g 100 600 200 30 re f`);
  await refuses('text', `${WHOLE}${textLine(100, 600, 'covers')}`);
  await refuses('a second picture', `${WHOLE}q 100 0 0 100 0 0 cm /J Do Q`, [image(2, 2, CORNERS), image(1, 1, Uint8Array.of(0))]);
  await refuses('a mask', `${WHOLE}q 600 0 0 100 0 0 cm /J Do Q`, [image(2, 2, CORNERS), image(8, 1, Uint8Array.of(0), '/DeviceGray', 1, '/ImageMask true').replace('/ColorSpace /DeviceGray', '')]);
  await refuses('a shading', `${WHOLE}/S sh`, undefined, { resources: '/Shading << /S << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 1 1] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> >> >>' });
  await refuses('cut away', `q 0 400 600 400 re W n ${WHOLE} Q`);
  await refuses('cut by something round', `q 0 0 m 600 0 l 300 800 l h W n ${WHOLE} Q`);
  await refuses('off the page', 'q 900 0 0 800 0 0 cm /I Do Q');
  await refuses('small', 'q 200 0 0 200 0 0 cm /I Do Q');
  await refuses('aslant', 'q 550 60 -60 700 60 0 cm /I Do Q');
  await refuses('faint', `/G gs ${WHOLE}`, undefined, { resources: '/ExtGState << /G << /ca 0.1 >> >>' });
  await refuses('a layer', `/OC /L BDC ${WHOLE} EMC`, undefined, { resources: '/Properties << /L << /Type /OCG /Name (x) >> >>' });
  await refuses('a stamp', WHOLE, undefined, { page: '/Annots [<< /Type /Annot /Subtype /Square /Rect [0 0 600 800] /IC [0 0 0] >>]' });
  await refuses('nothing', '');
});

test('a picture that is too large is refused before it is unpacked', async () => {
  await refuses('too large', WHOLE, [image(9000, 9000, Uint8Array.of(0))]);
});

const place = (x: number, y: number, long: number, turned = 0): Line => ({ x, y, cos: Math.cos(turned), sin: Math.sin(turned), from: 0, to: long, above: -20, below: 20 });
const rows = (lines: readonly Line[], rightToLeft = false) => rowsOf(lines.map((line) => ({ place: line, rightToLeft })));

test('a name and its price are one row where nothing speaks against it', () => {
  assert.deepEqual(rows([place(600, 102, 80), place(0, 100, 300), place(0, 160, 300), place(600, 158, 80)]), [[1, 0], [2, 3]]);
  assert.deepEqual(rows([place(600, 102, 80), place(0, 100, 300)], true), [[0, 1]], 'from right to left');
  // Three degrees: 600 dots to the right the price stands 31 dots lower, and the next name is 40 below.
  const [turned, down] = [0.052, Math.sin(0.052) * 600];
  assert.deepEqual(rows([place(0, 100, 300, turned), place(599, 100 + down, 80, turned), place(-3, 160, 300, turned), place(596, 160 + down, 80, turned)]), [[0, 1], [2, 3]]);
});

test('where it is not certain which of two rows something belongs to, it is put into neither', () => {
  assert.deepEqual(rows([place(0, 100, 300), place(600, 120, 80), place(0, 140, 300)]), [[0], [1], [2]]);
  assert.deepEqual(rows([place(0, 100, 300), place(200, 104, 300)]), [[0], [1]], 'one over the other');
});

test('the picture a person is shown is made by us from what was read, small and in 16 shades', async () => {
  const picture = { width: 3201, height: 1000, grey: Uint8Array.from({ length: 3201 * 1000 }, (_, at) => (at % 3201 < 1600 ? 0 : 255)) };
  const shown = shownOf(picture);
  assert.deepEqual([shown.wide, shown.high], [1600, 500]);
  const { width, height, grey } = readPng(await pngOf(shown));
  assert.deepEqual([width, height, grey[0], grey[1599]], [1600, 500, 0, 255]);
  assert.deepEqual([...readPng(await pngOf(shownOf({ width: 3, height: 1, grey: Uint8Array.from([0, 100, 255]) }))).grey], [0, 102, 255]);
});
