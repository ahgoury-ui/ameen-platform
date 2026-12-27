/** The program that reads pictures: what is refused in it, what it may open, and what it does without the files it reads with. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import type { AuditEntry } from '@ameen/kernel';
import { PICTURE_ENTRY, PICTURE_FILES, PICTURE_MODELS, READER_ENTRY, checkScan } from '@ameen/knowledge';
import { createPictureReader, type PictureReaderOptions } from '../src/reader/pictures.js';
import { T, reasonIs } from './knowledge-kit.js';

const SHOP = T('demo-shop');
const PROGRAMS = join(import.meta.dirname, 'programs');

const u32 = (...values: readonly number[]): Buffer => Buffer.concat(values.map((value) => Buffer.from([value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255])));
const chunk = (name: string, data: Uint8Array = Buffer.alloc(0)): Buffer => ((body) => Buffer.concat([u32(data.length), body, u32(crc32(body))]))(Buffer.concat([Buffer.from(name, 'latin1'), data]));
/** A PNG of eight bits a colour. `rows`: with the first byte of each. */
const png = (width: number, height: number, rows: Uint8Array, { colour = 0, before = [] as readonly Buffer[] } = {}): Buffer =>
  Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', Buffer.concat([u32(width, height), Buffer.from([8, colour, 0, 0, 0])])), ...before, chunk('IDAT', deflateSync(rows)), chunk('IEND')]);
/** The marks of a JPEG and nothing that could be decoded. */
const jpeg = (width: number, height: number, scans = 1): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc2, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]), ...new Array<Buffer>(scans).fill(Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x55])), Buffer.from([0xff, 0xd9])]);
const page = png(64, 64, Buffer.alloc(65 * 64));

function readerFor(t: TestContext, over: Partial<PictureReaderOptions> = {}) {
  const models = mkdtempSync(join(tmpdir(), 'picture-models-'));
  const entries: { tenant: string; entry: AuditEntry }[] = [];
  const lines: string[] = [];
  const reader = createPictureReader({
    languages: ['en', 'ar'], models, clock: { now: () => 0 }, log: (...line) => void lines.push(JSON.stringify(line)),
    ledger: { append: async (scope, entry) => (entries.push({ tenant: scope.tenantId, entry }), { sequence: entries.length, hash: '' } as never) }, ...over,
  });
  t.after(async () => {
    await reader.close();
    rmSync(models, { recursive: true, force: true });
  });
  return { reader, models, entries, lines, read: async (bytes: Uint8Array) => checkScan(await reader.read(SHOP, bytes)) };
}

test('without the files it reads with, or with others in their place, no picture is read, the staff are told whose fault it is, and it is on record', async (t) => {
  const { read, models, entries, lines } = readerFor(t);
  await assert.rejects(read(page), (error: Error) => reasonIs('models_missing')(error) && /nothing is wrong with yours/i.test(error.message));
  for (const { name, size } of Object.values(PICTURE_MODELS)) writeFileSync(join(models, name), Buffer.alloc(size));
  await assert.rejects(read(page), reasonIs('models_changed'));
  writeFileSync(join(models, PICTURE_MODELS.lines.name), 'short');
  await assert.rejects(read(page), reasonIs('models_changed'));
  assert.deepEqual(entries.map(({ tenant, entry: { type, data } }) => [tenant, type, data]), [['models_missing'], ['models_changed'], ['models_changed']].map(([reason]) => ['demo-shop', 'knowledge.pictures.refused', { reason }]));
  assert.equal(lines.length, 3);
});

test('an answer that only looks like one about its own files is no record of anything', async (t) => {
  const { reader, entries, lines } = readerFor(t, does('own fault and more'));
  await assert.rejects(async () => checkScan(await reader.read(SHOP, page)), reasonIs('reading_failed'));
  assert.deepEqual([entries, lines.filter((line) => line.includes('models'))], [[], []]);
});

test('hostile pictures are refused in the process, by name and soon', async (t) => {
  const { read, entries, reader } = readerFor(t, { settings: { memoryMb: 512 } });
  const hostile: readonly (readonly [string, Uint8Array, string])[] = [
    ['huge sides', png(4_000_000_000, 4_000_000_000, Buffer.alloc(0)), 'picture_too_large'],
    ['a bomb', png(8, 8, Buffer.alloc(100_000_000)), 'malformed'],
    ['two files in one', Buffer.concat([page, Buffer.from('%PDF-1.7')]), 'malformed'],
    ['one that moves', png(8, 8, Buffer.alloc(72), { before: [chunk('acTL', Buffer.alloc(8))] }), 'picture_form'],
    ['a huge JPEG', jpeg(65_535, 65_535), 'picture_too_large'],
    ['a JPEG of many scans', jpeg(4000, 4000, 1000), 'picture_form'],
    ['a JPEG with next to nothing in it', jpeg(4000, 5000), 'malformed'],
    ['WebP', Buffer.from('RIFF\u0010\0\0\0WEBPVP8 ', 'latin1'), 'picture_form'],
    ['no picture', Buffer.from('hello'), 'format_mismatch'],
  ];
  for (const [what, bytes, wanted] of hostile) {
    const began = performance.now();
    await assert.rejects(read(bytes), reasonIs(wanted), what);
    assert.ok(performance.now() - began < 15_000, what);
  }
  assert.deepEqual([entries.length, reader.running() <= 1], [0, true], 'a bad picture is no fault of the server');
});

test('the largest picture there may be is unpacked within the memory a process has', async (t) => {
  const { read } = readerFor(t);
  const [width, height] = [5000, 4000];
  await assert.rejects(read(png(width, height, Buffer.alloc((width * 4 + 1) * height), { colour: 6 })), reasonIs('models_missing'));
});

/** An answer comes a moment before its process has ended. */
async function gone(reader: { running(): number }): Promise<void> {
  for (let tries = 0; reader.running() > 0 && tries < 100; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(reader.running(), 0);
}
const BAD = { entry: join(PROGRAMS, 'reader-gone-bad.mjs') };
const does = (what: string): Partial<PictureReaderOptions> => ({ languages: [what as 'en'], settings: { timeoutMs: 1500, memoryMb: 256 }, program: BAD as never });

test('a page of a PDF is taken out in the same process, and only one that is a picture and nothing else', async (t) => {
  const { reader } = readerFor(t);
  const pdf = (content: string): Uint8Array => {
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\nabcd\nendstream'];
    let [file, table] = ['%PDF-1.7\n', ''];
    for (const [at, body] of objects.entries()) (table += `${String(file.length).padStart(10, '0')} 00000 n \n`), (file += `${at + 1} 0 obj\n${body}\nendobj\n`);
    return Buffer.from(`${file}xref\n0 6\n0000000000 65535 f \n${table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`, 'latin1');
  };
  const WHOLE = 'q 600 0 0 800 0 0 cm /I Do Q';
  const at = async (bytes: Uint8Array, number: number) => checkScan(await reader.read(SHOP, bytes, number));
  // The picture was found, and next come the files that are not there.
  await assert.rejects(at(pdf(WHOLE), 1), reasonIs('models_missing'));
  await assert.rejects(at(pdf(`${WHOLE} 0 g 100 600 200 30 re f`), 1), reasonIs('picture_form'));
  await assert.rejects(at(pdf(WHOLE), 2), reasonIs('malformed'));
  await assert.rejects(at(page, 1), reasonIs('malformed'));
});

test('one picture is read at a time, and a program that never ends is ended', async (t) => {
  const { reader } = readerFor(t, does('loop'));
  const two = Promise.allSettled([T('demo-shop'), T('demo-bank')].map((tenant) => reader.read(tenant, page)));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(reader.running(), 1);
  for (const result of await two) assert.ok(result.status === 'rejected' && reasonIs('reading_too_long')(result.reason));
  await gone(reader);
});

test('a program that takes too much memory, says too much or says nothing of sense gives no picture', async (t) => {
  for (const what of ['heap', 'flood', 'nonsense', 'exit']) {
    const { reader, read } = readerFor(t, { ...does(what), settings: { timeoutMs: 20_000, memoryMb: 256 } });
    await assert.rejects(read(page), (error: Error) => !error.message.includes('SECRET'), what);
    await gone(reader);
  }
});

test('the process of a picture may read the files it reads with and nothing beside them, write nothing, and start nothing', async (t) => {
  const { reader, models } = readerFor(t, does('rights'));
  for (const name of ['lines.onnx', 'of-the-operator.txt']) writeFileSync(join(models, name), 'x');
  const { passages: [passage] } = await reader.read(SHOP, page) as { passages: { text: string }[] };
  const { environment, network, ...rest } = JSON.parse(passage?.text ?? '') as Record<string, unknown>;
  assert.deepEqual(rest, {
    read: 'ERR_ACCESS_DENIED', list: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED', spawn: 'ERR_ACCESS_DENIED', worker: 'ERR_ACCESS_DENIED',
    native: 'ERR_DLOPEN_DISABLED', eval: 'EvalError', arguments: 2, beside: 'ERR_ACCESS_DENIED', model: 'done',
  });
  assert.ok(Array.isArray(environment) && typeof network === 'string');
});

test('it may open its own code and the files it reads with, no key, no setting and no data of the server', () => {
  assert.ok(existsSync(PICTURE_ENTRY), 'run "npm run typecheck" first: the reader is compiled code');
  const known = /(?:knowledge\/dist|node_modules\/@ameen\/kernel|kernel\/package\.json|kernel\/dist|node_modules\/onnxruntime-web|node_modules\/pdfjs-dist)$/;
  for (const file of PICTURE_FILES) assert.match(file.replaceAll('\\', '/'), known);
  assert.ok(PICTURE_FILES.length >= 6);
});

test('only this program keeps WebAssembly, and its memory has an end', () => {
  const alone = pathToFileURL(join(READER_ENTRY, '..', 'alone.js')).href;
  const code = `import { limitWebAssembly } from ${JSON.stringify(alone)}; limitWebAssembly(20 * 65536);
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 60000, shared: true }); let grown = 'grew';
    try { memory.grow(30); } catch { grown = 'ended'; } process.stdout.write(grown + memory.grow(10));`;
  const { stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(stdout, 'ended1');
});
