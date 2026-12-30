/** A signed parcel, checked offline: nothing in it can be changed, taken out, added or put in another place without being seen. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cryptoRegistry, type SigningKey } from '@ameen/kernel';
import { MANIFEST, SIGNATURE, compareMissing, compareRecords, createLocalSigner, jsonBytes, jsonLines, readTar, sealParcel, tarEnd, tarFile, verifyParcel, type ParcelVerification, type TarFile } from '../src/index.js';

const keyOf = (kid: string): SigningKey => cryptoRegistry.generateSigningKeyPair('ed25519', { kid }).privateKey;
const signer = createLocalSigner([keyOf('own')]);
const HEAD = { kind: 'evidence', tenantId: 'demo-shop', madeAt: '2026-12-29T10:00:00.000Z', about: { framework: 'x' } };
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const FILES: readonly TarFile[] = [{ path: 'about.json', bytes: jsonBytes({ a: 1 }) }, { path: 'notes/empty.txt', bytes: new Uint8Array(0) }, { path: 'notes/one.txt', bytes: text('x'.repeat(1300)) }];

async function* each<T>(items: Iterable<T>): AsyncGenerator<T> {
  yield* items;
}
const joined = (parts: readonly Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));
async function made(files: readonly TarFile[] = FILES, by = signer): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of sealParcel(each(files), { crypto: cryptoRegistry, signer: by, head: () => HEAD, record: async () => undefined })) parts.push(part.slice());
  return joined(parts);
}
/** Given out in pieces that fit nothing, as they come from a disk. */
function* pieces(bytes: Uint8Array, length = 700): Generator<Uint8Array> {
  for (let at = 0; at < bytes.byteLength; at += length) yield bytes.subarray(at, at + length);
}
const check = async (bytes: Uint8Array, keys = signer): Promise<ParcelVerification> => verifyParcel(each(pieces(bytes)), { trustedKeys: await keys.publicKeys() });
const codes = ({ findings }: ParcelVerification): string[] => findings.map(({ code }) => code);

async function filesOf(bytes: Uint8Array): Promise<TarFile[]> {
  const files: TarFile[] = [];
  for await (const file of readTar(each([bytes]))) files.push(file);
  return files;
}
const packed = (files: readonly TarFile[]): Uint8Array => joined([...files.flatMap((file) => [...tarFile(file)]), tarEnd()]);

test('a parcel verifies, in whatever pieces it is read, and says what it is', async () => {
  const bytes = await made();
  for (const length of [1, 511, 512, 4096, bytes.byteLength]) {
    const result = await verifyParcel(each(pieces(bytes, length)), { trustedKeys: await signer.publicKeys() });
    assert.deepEqual([result.ok, result.kind, result.tenantId, result.files, result.findings, result.notices], [true, 'evidence', 'demo-shop', 3, [], []]);
  }
  const embedded = await verifyParcel(each([bytes]), { trustEmbeddedKeys: true });
  assert.equal(embedded.ok, true);
  assert.match(embedded.notices.join(), /not who made it/);
  await assert.rejects(verifyParcel(each([bytes]), {}), /trusted public keys/);
});

test('a file that is changed, removed, added, renamed, repeated or put behind the list is refused', async () => {
  const files = await filesOf(await made());
  const at = (path: string): number => files.findIndex((file) => file.path === path);
  const changed = (path: string, change: (file: TarFile) => TarFile): TarFile[] => files.map((file) => (file.path === path ? change(file) : file));
  assert.equal((await check(packed(files))).ok, true, 'packed again as it was');
  const cases: Readonly<Record<string, readonly [readonly TarFile[], readonly string[]]>> = {
    changed: [changed('notes/one.txt', ({ path }) => ({ path, bytes: text('y'.repeat(1300)) })), ['file_changed']],
    shorter: [changed('notes/one.txt', ({ path, bytes }) => ({ path, bytes: bytes.subarray(1) })), ['file_changed']],
    removed: [files.filter(({ path }) => path !== 'notes/one.txt'), ['file_missing']],
    'an empty one removed': [files.filter(({ path }) => path !== 'notes/empty.txt'), ['file_missing']],
    added: [[{ path: 'notes/two.txt', bytes: text('z') }, ...files], ['file_added']],
    renamed: [changed('notes/one.txt', ({ bytes }) => ({ path: 'notes/other.txt', bytes })), ['file_missing', 'file_added']],
    repeated: [[files[at('about.json')] as TarFile, ...files], ['file_repeated']],
    behind: [[...files.filter(({ path }) => path !== 'about.json'), files[at('about.json')] as TarFile], ['file_added']],
    'without its list': [files.filter(({ path }) => path !== MANIFEST), ['manifest_invalid']],
    'without its signature': [files.filter(({ path }) => path !== SIGNATURE), ['signature_invalid']],
  };
  for (const [name, [given, expected]] of Object.entries(cases)) assert.deepEqual(codes(await check(packed(given))), expected, name);
});

test('a list that was made to fit what was changed does not carry the signature, nor does one that others signed', async () => {
  const files = await filesOf(await made());
  const manifest = JSON.parse(new TextDecoder().decode(files.find(({ path }) => path === MANIFEST)?.bytes)) as { tenantId: string; about: object };
  for (const change of [{ ...manifest, tenantId: 'demo-bank' }, { ...manifest, about: { framework: 'y' } }]) assert.deepEqual(codes(await check(packed(files.map((file) => (file.path === MANIFEST ? { path: MANIFEST, bytes: jsonBytes(change) } : file))))), ['signature_invalid']);
  // Another reading of the same text is not made up for it.
  assert.deepEqual(codes(await check(packed(files.map((file) => (file.path === MANIFEST ? { path: MANIFEST, bytes: text(JSON.stringify(manifest)) } : file))))), ['manifest_invalid']);
  const stranger = createLocalSigner([keyOf('own')]);
  assert.deepEqual(codes(await check(await made(FILES, stranger))), ['signature_invalid'], 'the same name of a key is not the same key');
});

test('one that was cut short, or in which any single byte of a header, a padding or the end differs, is refused', async () => {
  const bytes = await made();
  for (const length of [0, 100, 512, bytes.byteLength - 1024, bytes.byteLength - 512, bytes.byteLength - 1]) assert.equal((await check(bytes.subarray(0, length))).ok, false, `cut at ${length}`);
  assert.equal((await check(joined([bytes, new Uint8Array(1)]))).ok, false, 'something after the end');
  const keys = Buffer.from(bytes).indexOf('"keys": [');
  let tried = 0;
  for (let at = 0; at < bytes.byteLength; at += at < 1024 ? 1 : 97) {
    const other = bytes.slice();
    other[at] = (other[at] as number) ^ 1;
    // The keys inside are only for whoever has no others; they are not what is trusted here.
    const result = await check(other);
    if (result.ok) assert.ok(at > keys && keys > 0, `byte ${at}`);
    tried += 1;
  }
  assert.ok(tried > 1000);
});

test('a name that leads elsewhere is neither written nor read', async () => {
  for (const path of ['../x', '/x', 'a/../x', 'A', 'a//b', '.x', 'a/.x', 'a\\b', '', 'a'.repeat(101)]) assert.throws(() => [...tarFile({ path, bytes: text('x') })], /cannot be called/, path);
  const [header, ...rest] = [...tarFile({ path: 'aa/x', bytes: text('x') })];
  const forged = (header as Uint8Array).slice();
  forged.set(text('../x'), 0);
  assert.deepEqual(codes(await check(joined([forged, ...rest, tarEnd()]))).at(0), 'unreadable');
  await assert.rejects(made([FILES[0] as TarFile, FILES[0] as TarFile]), /two files/);
});

test('what is not on record is not given out: without the record there is no list and no signature', async () => {
  const given: Uint8Array[] = [];
  await assert.rejects(async () => {
    for await (const part of sealParcel(each(FILES), { crypto: cryptoRegistry, signer, head: () => HEAD, record: async () => Promise.reject(new Error('the ledger takes nothing')) })) given.push(part);
  }, /takes nothing/);
  assert.deepEqual(codes(await check(joined(given))), ['unreadable', 'manifest_invalid']);
});

test('records that do not follow each other are seen, and they are held against an exported ledger', async () => {
  const digest = (n: number): object => ({ alg: 'sha-256', value: `v${n}` });
  const record = (n: number, more: object = {}): object => ({ sequence: n, previous: digest(n - 1), hash: digest(n), ...more });
  const of = async (records: readonly object[], most = 200): Promise<ParcelVerification> => {
    const files: TarFile[] = [];
    for await (const file of jsonLines('records', records, { most })) files.push(file);
    assert.ok(files.length > 1 || most > 1000);
    return check(await made(files));
  };
  const good = await of([4, 5, 6, 7].map((n) => record(n)));
  assert.equal(good.ok, true);
  assert.deepEqual([...good.records.keys()], [4, 5, 6, 7]);
  assert.ok(codes(await of([record(4), record(6), record(7)])).includes('records_broken'));
  assert.ok(codes(await of([record(4), record(5, { previous: digest(9) }), record(6)])).includes('records_broken'));
  const exported = [1, 2, 3, 4, 5, 6, 7, 8].map((sequence) => ({ sequence, hash: digest(sequence) }));
  assert.deepEqual(compareRecords(good.records, exported), []);
  assert.equal(compareRecords(good.records, exported.map((one) => (one.sequence === 6 ? { sequence: 6, hash: digest(66) } : one))).length, 1);
  assert.equal(compareRecords(good.records, exported.slice(0, 6)).length, 1);
});

test('every common program for tar can open one', (t) => {
  const program = spawnSync('tar', ['--version']);
  if (program.error) return void t.skip('SKIP: there is no tar on this computer');
  return made().then((bytes) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-parcel-'));
    try {
      writeFileSync(join(directory, 'x.tar'), bytes);
      const opened = spawnSync('tar', ['-xf', 'x.tar'], { cwd: directory, encoding: 'utf8' });
      assert.equal(opened.status, 0, opened.stderr);
      assert.deepEqual(readdirSync(directory).sort(), ['about.json', 'manifest.json', 'notes', 'signature.json', 'x.tar']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

test('numbers that hold no record are passed over only where a line of the pack names exactly them, and what follows is held to the place the line ends at', async () => {
  const digest = (n: number): object => ({ alg: 'sha-256', value: `v${n}` });
  const record = (n: number, previous = n - 1): object => ({ sequence: n, previous: digest(previous), hash: digest(n) });
  const missing = (from: number, through: number): object => ({ missing: { from, through }, why: 'the ledger holds no record with these numbers' });
  const of = async (records: readonly object[]): Promise<ParcelVerification> => {
    const files: TarFile[] = [];
    for await (const file of jsonLines('records', records, { most: 200 })) files.push(file);
    return check(await made(files));
  };
  // Record 6 was lost: 7 names the digest of a record that is not there, and the line says so.
  const told = await of([record(4), record(5), missing(6, 6), record(7), record(8)]);
  assert.deepEqual([told.ok, [...told.records.keys()]], [true, [4, 5, 7, 8]]);
  assert.equal((await of([missing(1, 3), record(4), record(5), missing(6, 9)])).ok, true, 'at the beginning and at the end of a period');
  for (const [what, records] of Object.entries({
    'no line': [record(4), record(5), record(7)],
    'a line that names fewer numbers': [record(4), record(5), missing(6, 6), record(8)],
    'a line that names more': [record(4), record(5), missing(6, 8), record(7)],
    'a line that begins elsewhere': [record(4), record(5), missing(7, 7), record(8)],
    'a line where nothing is missing': [record(4), record(5), missing(6, 5), record(6)],
    'a line over records that are there': [record(4), missing(5, 5), record(5), record(6)],
    'two lines in a row': [record(4), missing(5, 5), missing(6, 6), record(7)],
    'a line that is no line': [record(4), { missing: { from: '5', through: 5 } }, record(6)],
  })) assert.ok(codes(await of(records)).includes('records_broken'), what);
  // The numbers are given back and said, whatever else is found: the line alone shows nothing.
  assert.deepEqual(told.missing, [{ from: 6, through: 6 }]);
  assert.deepEqual(told.notices.filter((notice) => /really lost/.test(notice)), ['the pack holds no record 6 and says that the ledger holds none: only the exported ledger can show that they were really lost']);
  const two = await of([missing(1, 3), record(4), record(5), missing(6, 9)]);
  assert.deepEqual(two.missing, [{ from: 1, through: 3 }, { from: 6, through: 9 }]);
  assert.equal(two.notices.filter((notice) => /records 1 to 3|records 6 to 9/.test(notice)).length, 2);
  assert.deepEqual((await of([record(4), record(5)])).missing, []);
  // Beside such a line the links still hold among the records that are there.
  assert.ok(codes(await of([record(4), missing(5, 5), record(6), record(7, 9)])).includes('records_broken'));
});

test('numbers a pack names as missing are held against the exported ledger: a record that is there was left out, and an export that does not reach over them shows nothing', () => {
  const whole = { firstSequence: 1, lastSequence: 8 };
  const found = (missing: readonly { from: number; through: number }[], exported: typeof whole, held: readonly number[]): string[] => compareMissing(missing, exported, held).map(({ code, detail }) => `${code}: ${detail}`);
  assert.deepEqual(found([{ from: 6, through: 6 }], whole, []), [], 'the export holds none of them');
  assert.deepEqual(found([], whole, [1, 2, 3]), []);
  assert.deepEqual(found([{ from: 6, through: 6 }], whole, [6]), ['records_withheld: the pack says that the ledger holds no record 6, and the exported ledger holds record 6']);
  assert.deepEqual(found([{ from: 2, through: 3 }, { from: 5, through: 7 }], whole, [7, 6]), ['records_withheld: the pack says that the ledger holds no records 5 to 7, and the exported ledger holds 2 of them, the first is record 6']);
  assert.match(found([{ from: 6, through: 9 }], whole, [])[0] ?? '', /^missing_unshown: the exported ledger holds records 1 to 8: it does not reach over records 6 to 9/, 'an export that ends among them');
  assert.match(found([{ from: 6, through: 8 }], whole, [])[0] ?? '', /^missing_unshown/, 'an export that ends with them');
  assert.match(found([{ from: 2, through: 3 }], { firstSequence: 5, lastSequence: 9 }, [])[0] ?? '', /^missing_unshown/, 'an export that begins after them');
  assert.match(found([{ from: 4, through: 6 }], { firstSequence: 5, lastSequence: 9 }, [5, 6])[0] ?? '', /^records_withheld/, 'an export that begins among them and holds one');
});
