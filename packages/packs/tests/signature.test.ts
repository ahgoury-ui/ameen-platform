import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createCryptoRegistry, cryptoRegistry, type SignatureAlgorithm } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, SIGNATURE_FILE, createPackLoader, parseTrustedKeys, readPackFiles, signPack } from '../src/index.js';
import { HOOKS, KEYS, TRUST, codeOf, filesOf, samplePack, signed } from './helpers.js';

const loader = createPackLoader({ trust: TRUST, hooks: HOOKS });
const load = (files: ReadonlyMap<string, string>): unknown => loader.loadFiles(files, 'shop');
const SIGNATURE = codeOf('signature_invalid');

test('a signed pack loads, frozen, and says who signed it', () => {
  const pack = loader.loadFiles(signed(samplePack()), 'shop');
  assert.deepEqual([pack.id, pack.version, pack.signature.keyIds, pack.signature.algorithms], ['shop', '1.0.0', ['release-1'], ['ed25519']]);
  assert.match(pack.signature.digest, /^sha-256:/);
  assert.throws(() => ((pack.content.actions[0] as unknown as { access: string }).access = 'write'), TypeError);
});

test('changing any one file fails the signature: every kind of file, hooks and evaluation sets included', () => {
  const files = signed(samplePack());
  for (const path of files.keys()) {
    if (path === SIGNATURE_FILE) continue;
    const spoiled = new Map(files).set(path, `${files.get(path) ?? ''} `);
    assert.throws(() => load(spoiled), codeOf('signature_invalid', new RegExp(`${path.replaceAll('.', '\\.')} was changed`)), path);
  }
});

test('adding, removing or renaming a file fails the signature', () => {
  const files = signed(samplePack());
  assert.throws(() => load(new Map(files).set('hooks/extra.ts', 'export {};')), codeOf('signature_invalid', /hooks\/extra\.ts was added/));
  for (const path of ['README.md', 'hooks/index.ts', 'evals/slots.jsonl']) {
    const without = new Map(files);
    without.delete(path);
    assert.throws(() => load(without), codeOf('signature_invalid', /is missing/), path);
    assert.throws(() => load(new Map(without).set(`${path.replace('.', '2.')}`, files.get(path) ?? '')), SIGNATURE, path);
  }
});

test('a list of digests that was changed together with the file still fails', () => {
  const files = signed(samplePack());
  const statement = JSON.parse(files.get(SIGNATURE_FILE) ?? '') as { files: Record<string, string> };
  files.set('README.md', 'other');
  statement.files['README.md'] = cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', 'other'));
  assert.throws(() => load(files.set(SIGNATURE_FILE, JSON.stringify(statement))), codeOf('signature_invalid', /not made by a trusted key/));
});

test('no signature, a signature that is not one, and one for another pack or version are refused', () => {
  const files = filesOf(samplePack());
  assert.throws(() => load(files), codeOf('signature_invalid', /there is no signature\.json/));
  for (const text of ['', '{}', '[]', 'null', '{"format":2}']) assert.throws(() => load(new Map(files).set(SIGNATURE_FILE, text)), SIGNATURE, text);
  assert.throws(() => load(signed(samplePack(), { id: 'other', version: '1.0.0' })), codeOf('signature_invalid', /it is for other/));
  assert.throws(() => load(signed(samplePack(), { id: 'shop', version: '0.9.0' })), codeOf('signature_invalid', /it is for shop 0\.9\.0/));
  const relabelled = signed(samplePack());
  relabelled.set(SIGNATURE_FILE, (relabelled.get(SIGNATURE_FILE) ?? '').replace('"version":"1.0.0"', '"version":"1.0.1"'));
  assert.throws(() => load(relabelled), codeOf('signature_invalid', /not made by a trusted key/));
});

test('a key nobody trusts is refused, also under the id of a trusted one', () => {
  const files = filesOf(samplePack());
  for (const kid of ['stranger', 'release-1']) {
    const stranger = cryptoRegistry.generateSigningKeyPair('ed25519', { kid });
    files.set(SIGNATURE_FILE, JSON.stringify(signPack(cryptoRegistry, { id: 'shop', version: '1.0.0' }, files, [stranger.privateKey])));
    assert.throws(() => load(files), SIGNATURE, kid);
  }
  assert.throws(() => createPackLoader({ trust: { keys: [] } }), codeOf('signature_invalid', /no key is trusted/));
});

test('a key is replaced by trusting both for a while', () => {
  const next = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'release-2' });
  const files = filesOf(samplePack());
  files.set(SIGNATURE_FILE, JSON.stringify(signPack(cryptoRegistry, { id: 'shop', version: '1.0.0' }, files, [next.privateKey])));
  const both = createPackLoader({ hooks: HOOKS, trust: { keys: [...TRUST.keys, cryptoRegistry.exportPublicKey(next.publicKey)] } });
  assert.deepEqual(both.loadFiles(files, 'shop').signature.keyIds, ['release-2']);
  assert.equal(both.loadFiles(signed(samplePack()), 'shop').id, 'shop');
  assert.throws(() => load(files), SIGNATURE);
});

const hasPq = cryptoRegistry.isAvailable('ml-dsa-65');
const pair = (alg: SignatureAlgorithm, kid: string) => cryptoRegistry.generateSigningKeyPair(alg, { kid });

test('an algorithm that is not allowed is refused, and one that is required must be there', { skip: hasPq ? false : 'this runtime has no ml-dsa-65' }, () => {
  const [classic, pq] = [pair('ed25519', 'classic'), pair('ml-dsa-65', 'pq')];
  const keys = [cryptoRegistry.exportPublicKey(classic.publicKey), cryptoRegistry.exportPublicKey(pq.publicKey)];
  const files = filesOf(samplePack());
  const sign = (...with_: Parameters<typeof signPack>[3][number][]) => new Map(files).set(SIGNATURE_FILE, JSON.stringify(signPack(cryptoRegistry, { id: 'shop', version: '1.0.0' }, files, with_)));
  const [both, one] = [sign(classic.privateKey, pq.privateKey), sign(classic.privateKey)];

  assert.deepEqual(createPackLoader({ hooks: HOOKS, trust: { keys } }).loadFiles(both, 'shop').signature.algorithms, ['ed25519', 'ml-dsa-65']);
  const strict = createPackLoader({ hooks: HOOKS, trust: { keys, require: ['ed25519', 'ml-dsa-65'] } });
  assert.throws(() => strict.loadFiles(one, 'shop'), SIGNATURE);
  const classicOnly = createPackLoader({ hooks: HOOKS, trust: { keys: keys.slice(0, 1), allow: ['ed25519'] } });
  assert.throws(() => classicOnly.loadFiles(both, 'shop'), codeOf('algorithm_not_allowed'));

  // Every signature on the pack must be by a trusted key, so an operator trusts one key for each algorithm the pack is signed with.
  const halfTrusted = createPackLoader({ hooks: HOOKS, trust: { keys: keys.slice(0, 1) } });
  assert.throws(() => halfTrusted.loadFiles(both, 'shop'), codeOf('signature_invalid', /not made by a trusted key/));
  assert.deepEqual(halfTrusted.loadFiles(one, 'shop').signature.algorithms, ['ed25519']);

  // A runtime without the algorithm: the classical signature decides, and the record says what was not checked.
  const older = createPackLoader({ hooks: HOOKS, crypto: createCryptoRegistry({ disabled: ['ml-dsa-65'] }), trust: { keys } });
  const { algorithms, notices } = older.loadFiles(both, 'shop').signature;
  assert.deepEqual(algorithms, ['ed25519']);
  assert.ok(notices.some((notice) => /ml-dsa-65 signature of shop was not checked/.test(notice)), notices.join('\n'));
  assert.throws(() => createPackLoader({ hooks: HOOKS, crypto: createCryptoRegistry({ disabled: ['ml-dsa-65'] }), trust: { keys, require: ['ml-dsa-65'] } }).loadFiles(both, 'shop'), codeOf('algorithm_unsupported'));
});

test('the development key is refused unless it is accepted in so many words, whatever id it is given', () => {
  assert.ok(DEVELOPMENT_KEYS.length > 0);
  for (const key of DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg))) {
    for (const kid of [key.kid ?? '', 'release-7']) assert.throws(() => createPackLoader({ trust: { keys: [...TRUST.keys, { ...key, kid }] } }), codeOf('signature_invalid', /development key/));
  }
  const open = createPackLoader({ hooks: HOOKS, trust: { keys: [...TRUST.keys, ...DEVELOPMENT_KEYS], developmentKeys: 'accept' } });
  assert.ok(open.loadFiles(signed(samplePack()), 'shop').signature.notices.some((notice) => /anyone can sign with it/.test(notice)));
});

test('trusted keys are read from an operator file and from nothing looser', () => {
  const [key] = TRUST.keys;
  assert.deepEqual(parseTrustedKeys(JSON.stringify([key])), [key]);
  assert.deepEqual(parseTrustedKeys(JSON.stringify({ keys: [key] })), [key]);
  assert.throws(() => parseTrustedKeys('{'), codeOf('validation_failed', /is not JSON/));
  assert.throws(() => createPackLoader({ trust: { keys: [...TRUST.keys, ...DEVELOPMENT_KEYS.filter(({ alg }) => alg !== 'ed25519')], allow: ['ed25519'], developmentKeys: 'accept' } }), codeOf('algorithm_not_allowed'));
  for (const text of ['', '[]', '{}', '[1]', JSON.stringify([{ ...key, pkcs8: 'x' }]), JSON.stringify([{ alg: 'ed25519' }])]) assert.throws(() => parseTrustedKeys(text), codeOf('validation_failed'), text);
  assert.equal(KEYS.privateKey.kid, 'release-1');
});

function onDisk(t: TestContext, files: ReadonlyMap<string, string>, name = 'shop'): string {
  const root = mkdtempSync(join(tmpdir(), 'ameen-pack-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, name, path)), { recursive: true });
    writeFileSync(join(root, name, path), text);
  }
  return join(root, name);
}

test('a checkout with either line ending is the same pack; any other change of white space is not', async (t) => {
  const files = signed(samplePack());
  const windows = new Map([...files].map(([path, text]) => [path, text.replaceAll('\n', '\r\n')]));
  assert.equal((await loader.load(onDisk(t, files))).signature.digest, (await loader.load(onDisk(t, windows))).signature.digest);
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('README.md', '# Shop\r'))), SIGNATURE);
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('README.md', '\ufeff# Shop\n'))), SIGNATURE);
});

test('a pack on disk has files of known kinds only, no links, and the name of its directory', async (t) => {
  const files = signed(samplePack());
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('hooks/run.js', ''))), codeOf('validation_failed', /not a kind of file/));
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('Thumbs.db', ''))), codeOf('validation_failed'));
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('data/a b.json', '{}'))), codeOf('validation_failed', /not a usable name/));
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('data/1/2/3/4/5/6/7.json', '{}'))), codeOf('validation_failed', /nested too deep/));
  const latin = onDisk(t, files);
  writeFileSync(join(latin, 'README.md'), Uint8Array.of(0x23, 0xe9));
  await assert.rejects(loader.load(latin), codeOf('validation_failed', /not UTF-8/));
  await assert.rejects(loader.load(onDisk(t, new Map(files).set('data/big.json', ' '.repeat(600_000)))), codeOf('validation_failed', /size limits/));
  await assert.rejects(loader.load(onDisk(t, files, 'store')), codeOf('validation_failed', /calls itself shop/));
  await assert.rejects(readPackFiles(join(tmpdir(), 'ameen-no-such-pack')), codeOf('unavailable'));
  const directory = onDisk(t, files);
  try {
    symlinkSync(join(directory, 'data'), join(directory, 'more'), 'junction');
  } catch {
    return t.diagnostic('links cannot be made here');
  }
  await assert.rejects(loader.load(directory), codeOf('validation_failed', /neither a file nor a directory/));
});

test('of several packs, all load or none', async (t) => {
  const directory = dirname(onDisk(t, signed(samplePack())));
  assert.deepEqual((await loader.loadAll(directory)).map(({ id }) => id), ['shop']);
  mkdirSync(join(directory, 'second'));
  await assert.rejects(loader.loadAll(directory), SIGNATURE);
  assert.deepEqual((await loader.loadAll(directory, ['shop'])).map(({ id }) => id), ['shop']);
  await assert.rejects(loader.loadAll(directory, ['../shop']), codeOf('validation_failed'));
  await assert.rejects(loader.loadAll(join(directory, 'nowhere')), codeOf('unavailable'));
});
