/** What a picture unpacks to, and what is refused before anything is made of its size. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { marksOf, readJpeg } from '../src/pictures/jpeg.js';
import { pictureFormatOf } from '../src/pictures/picture.js';
import { readPng } from '../src/pictures/png.js';
import { assertLines } from '../src/pictures/scan.js';
import { PNG_START, chunk, header, heldAs, jpegSegment, makeJpeg, makePng, plainRows } from './make-pictures.js';

const reason = (wanted: string) => (error: unknown): boolean => {
  assert.equal((error as { details?: { reason: string } }).details?.reason, wanted, String(error));
  return true;
};
const refusesPng = (file: Buffer, wanted: string, what: string): void => assert.throws(() => readPng(file), reason(wanted), what);
const small = (over = {}): Buffer => makePng({ width: 2, height: 2, rows: plainRows(2, 2, (x, y) => x * 100 + y * 10), ...over });

test('a PNG gives its shades, whatever its colours, depth and the way its rows were made', () => {
  assert.deepEqual([...readPng(small()).grey], [0, 100, 10, 110]);
  // Each way a row may be made from its neighbours, with the rows written out by hand.
  const rows = Buffer.from([0, 10, 20, 30, 1, 5, 5, 5, 2, 1, 1, 1, 3, 2, 2, 2, 4, 1, 1, 1]);
  assert.deepEqual([...readPng(makePng({ width: 3, height: 5, rows })).grey], [10, 20, 30, 5, 10, 15, 6, 11, 16, 5, 10, 15, 6, 11, 16]);
  assert.deepEqual([...readPng(makePng({ width: 10, height: 1, depth: 1, rows: Buffer.from([0, 0b10101010, 0b11000000]) })).grey], [255, 0, 255, 0, 255, 0, 255, 0, 255, 255]);
  assert.deepEqual([...readPng(makePng({ width: 2, height: 1, depth: 16, rows: Buffer.from([0, 0x80, 0xff, 0x10, 0x00]) })).grey], [0x80, 0x10]);
  assert.deepEqual([...readPng(makePng({ width: 3, height: 1, colour: 2, rows: Buffer.from([0, 255, 255, 255, 0, 0, 0, 255, 0, 0]) })).grey], [255, 0, 77]);
  assert.deepEqual([...readPng(makePng({ width: 4, height: 1, depth: 2, colour: 3, rows: Buffer.from([0, 0b00011011]), before: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255, 128, 128, 128, 9, 9, 9]))] })).grey], [0, 255, 128, 9]);
});

test('what is see-through is seen on white, so letters nobody sees are not read', () => {
  assert.deepEqual([...readPng(makePng({ width: 3, height: 1, colour: 4, rows: Buffer.from([0, 0, 255, 0, 0, 0, 128]) })).grey], [0, 255, 127]);
  assert.deepEqual([...readPng(makePng({ width: 1, height: 1, colour: 6, rows: Buffer.from([0, 0, 0, 0, 0]) })).grey], [255]);
  assert.deepEqual([...readPng(small({ before: [chunk('tRNS', Buffer.from([0, 100]))] })).grey], [0, 255, 10, 110]);
  assert.deepEqual([...readPng(makePng({ width: 2, height: 1, depth: 8, colour: 3, rows: Buffer.from([0, 0, 1]), before: [chunk('PLTE', Buffer.alloc(6)), chunk('tRNS', Buffer.from([0]))] })).grey], [255, 0]);
});

test('one colour may be see-through: only a dot that has all of it, to the last bit', () => {
  const clear = (...values: readonly number[]): Buffer[] => [chunk('tRNS', Buffer.from(values.flatMap((value) => [value >> 8, value & 255])))];
  assert.deepEqual([...readPng(makePng({ width: 4, height: 1, colour: 2, rows: Buffer.from([0, 1, 2, 3, 1, 2, 4, 0, 2, 3, 1, 0, 3]), before: clear(1, 2, 3) })).grey], [255, 2, 2, 1]);
  assert.deepEqual([...readPng(makePng({ width: 2, height: 1, depth: 16, rows: Buffer.from([0, 7, 1, 7, 2]), before: clear(0x0701) })).grey], [255, 7]);
  assert.deepEqual([...readPng(makePng({ width: 2, height: 1, depth: 16, colour: 2, rows: Buffer.from([0, 0, 1, 0, 2, 0, 3, 0, 1, 0, 2, 9, 3]), before: clear(1, 2, 3) })).grey], [255, 1]);
});

test('a see-through colour makes no work of another order for every dot', () => {
  // In a process of its own, as a picture is read: what the tests before did changes how fast the same code is.
  const code = `const { readPng } = await import(${JSON.stringify(new URL('../src/pictures/png.ts', import.meta.url).href)});
    const { makePng, chunk } = await import(${JSON.stringify(new URL('make-pictures.ts', import.meta.url).href)});
    const [width, height] = [2000, 1500];
    const timeOf = (before) => {
      const file = makePng({ width, height, depth: 16, colour: 2, rows: Buffer.alloc((width * 6 + 1) * height), before });
      const began = performance.now();
      readPng(file);
      return performance.now() - began;
    };
    timeOf([]);
    console.log(timeOf([chunk('tRNS', Buffer.alloc(6))]) / timeOf([]));`;
  const { stdout, stderr } = spawnSync(process.execPath, [...process.execArgv.filter((option) => !option.startsWith('--test')), '--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.ok(Number(stdout) > 0, stderr);
  assert.ok(Number(stdout) < 8, `${stdout.trim()} times as long`);
});

test('huge sides and rows that unpack to more than they say are refused before anything is made of them', () => {
  const before = process.memoryUsage().arrayBuffers;
  for (const [width, height] of [[100_000, 1], [1, 4_294_967_295], [10_000, 10_000], [5000, 4001]] as const) refusesPng(Buffer.concat([PNG_START, chunk('IHDR', header(width, height, 8, 0)), chunk('IDAT'), chunk('IEND')]), 'picture_too_large', `${width} by ${height}`);
  refusesPng(makePng({ width: 4000, height: 4000, depth: 16, colour: 6, rows: Buffer.alloc(9) }), 'picture_too_large', 'many bytes for each dot');
  refusesPng(makePng({ width: 0, height: 4, rows: Buffer.alloc(9) }), 'malformed', 'no width');
  assert.ok(process.memoryUsage().arrayBuffers - before < 5_000_000);
  // 50 MB of nothing in 50 kB, for a picture of four dots.
  refusesPng(small({ rows: Buffer.alloc(50_000_000) }), 'malformed', 'more than it says');
  refusesPng(small({ rows: Buffer.alloc(5) }), 'malformed', 'less than it says');
});

test('a PNG that is broken, moves, hides something behind its end or in its data, or has parts nobody knows is refused', () => {
  const whole = small();
  for (let length = 0; length < whole.length; length += 1) assert.throws(() => readPng(whole.subarray(0, length)), reason('malformed'));
  // Any bit that is turned over is found by the checksum of its part.
  for (let at = 8; at < whole.length; at += 1) assert.throws(() => readPng(Buffer.from(whole.map((byte, one) => (one === at ? byte ^ 1 : byte)))), `byte ${at}`);
  refusesPng(Buffer.concat([whole, Buffer.from('PK\u0003\u0004')]), 'malformed', 'another file behind it');
  refusesPng(small({ before: [chunk('acTL', Buffer.alloc(8))] }), 'picture_form', 'moves');
  refusesPng(small({ interlace: 1 }), 'picture_form', 'interlaced');
  refusesPng(small({ interlace: 2 }), 'malformed', 'a way of interlacing there is not');
  refusesPng(small({ before: [chunk('ABCD')] }), 'malformed', 'a needed part nobody knows');
  refusesPng(small({ before: [chunk('IHDR', header(2, 2, 8, 0))] }), 'malformed', 'two heads');
  refusesPng(small({ after: [chunk('tEXt', Buffer.from('a')), chunk('IDAT', deflateSync(Buffer.alloc(6)))] }), 'malformed', 'data in two places');
  refusesPng(small({ rows: Buffer.from([9, 0, 0, 0, 0, 0]) }), 'malformed', 'a way of making rows there is not');
  refusesPng(makePng({ width: 1, height: 1, colour: 3, rows: Buffer.from([0, 7]), before: [chunk('PLTE', Buffer.alloc(3))] }), 'malformed', 'a colour that is not in its list');
  refusesPng(Buffer.concat([PNG_START, chunk('IHDR', header(2, 2, 8, 0)), chunk('IDAT', Buffer.concat([deflateSync(plainRows(2, 2, () => 0)), Buffer.from('hidden')])), chunk('IEND')]), 'malformed', 'something behind the packed rows');
  assert.deepEqual([...readPng(small({ after: [chunk('tEXt', Buffer.from('a note'))] })).grey], [0, 100, 10, 110], 'a note is no fault');
});

test('a JPEG gives its shades, turned the way the camera was held', async () => {
  const picture = await readJpeg(makeJpeg(16, 8, [40, 200]));
  assert.deepEqual([picture.width, picture.height, picture.grey[0], picture.grey[15]], [16, 8, 40, 200]);
  const corners = async (held: number): Promise<unknown> => {
    const { width, height, grey } = await readJpeg(makeJpeg(16, 8, [40, 200], { extra: [heldAs(held)] }));
    return [width, height, grey[0], grey[width - 1], grey[(height - 1) * width]];
  };
  assert.deepEqual(await Promise.all([1, 3, 6, 8, 99].map(corners)), [[16, 8, 40, 200, 40], [16, 8, 200, 40, 200], [8, 16, 40, 40, 200], [8, 16, 200, 200, 40], [16, 8, 40, 200, 40]]);
  // Phones write other pictures and films behind the picture. They are not looked at.
  assert.equal((await readJpeg(makeJpeg(8, 8, [40], { behind: Buffer.from('a film') }))).grey[0], 40);
});

test('a JPEG with huge sides, without a height, of another kind, that goes over itself again and again, or that ends too soon is refused by its marks', async () => {
  const refuses = (file: Buffer, wanted: string, what: string): void => assert.throws(() => marksOf(file), reason(wanted), what);
  refuses(makeJpeg(65_535, 65_535, [1]), 'picture_too_large', 'huge');
  refuses(makeJpeg(8, 0, [1]), 'malformed', 'no height');
  refuses(makeJpeg(8, 8, [1], { frame: 0xc2, scans: 500 }), 'picture_form', 'many times');
  for (const frame of [0xc3, 0xc9, 0xca]) refuses(makeJpeg(8, 8, [1], { frame }), 'picture_form', `frame ${frame}`);
  refuses(makeJpeg(8, 8, [1], { extra: [jpegSegment(0xc0, [8, 0, 8, 0, 8, 4, 1, 17, 0, 2, 17, 0, 3, 17, 0, 4, 17, 0])] }), 'picture_form', 'the colours of a press');
  refuses(makeJpeg(8, 8, [1], { extra: [jpegSegment(0xc0, [8, 0, 8, 0, 8, 1, 1, 0xff, 0])] }), 'malformed', 'a share of the picture there is not');
  refuses(makeJpeg(8, 8, [1], { extra: [jpegSegment(0xc0, [8, 0, 8, 0, 8, 1, 1, 17, 0])] }), 'malformed', 'two frames');
  const whole = makeJpeg(16, 16, [10, 60, 110, 160]);
  for (let length = 2; length < whole.length; length += 1) refuses(whole.subarray(0, length), 'malformed', `cut at ${length}`);
  await assert.rejects(readJpeg(makeJpeg(64, 64, [10, 60])), reason('malformed'), 'a page of which a part is missing');
});

test('a picture is known by its first bytes, and other kinds are told what to do', () => {
  assert.deepEqual([small(), makeJpeg(8, 8, [1])].map(pictureFormatOf), ['png', 'jpeg']);
  for (const start of ['II*\0', 'MM\0*', 'GIF89a', 'BM12', 'RIFF\u0010\0\0\0WEBPVP8 ']) assert.throws(() => pictureFormatOf(Buffer.from(start, 'latin1')), reason('picture_form'), start);
  for (const start of ['', '%PDF-1.7', '<svg/>']) assert.throws(() => pictureFormatOf(Buffer.from(start)), reason('format_mismatch'), start);
});

test('a page is refused by its lines before one of them is read: none, more than are read in time, or lying on its side', () => {
  const lines = (count: number, long = 300): Parameters<typeof assertLines>[0] => Array.from({ length: count }, (_, at) => ({ x: 0, y: at * 20, cos: 1, sin: 0, from: 0, to: long, above: -8, below: 8 }));
  assertLines(lines(400));
  assert.throws(() => assertLines([]), reason('no_text'));
  assert.throws(() => assertLines(lines(401)), reason('picture_too_full'));
  assert.throws(() => assertLines([...lines(3, 5), ...lines(1)]), reason('picture_turned'));
});
