import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry as c, postgresPasswordVerifier, type Digest, type HashAlgorithm, type MacAlgorithm } from '../src/index.js';
import { assertCode, flip, hex, toHex, utf8, fromB64u } from './helpers.js';

const HASH_VECTORS: Record<HashAlgorithm, string> = {
  'sha-256': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  'sha-512':
    'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
  'sha3-256': '3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532',
  'sha3-512':
    'b751850b1a57168a5693cd924b6b096e08f621827444f70d884f5d0240d2712e10e116e9192af3c91a7ec57647e3934057340b4cf408d5a56592f8274eec53f0',
};

test('hash: known answers for "abc", each tagged with its algorithm', () => {
  for (const [alg, expected] of Object.entries(HASH_VECTORS) as [HashAlgorithm, string][]) {
    const digest = c.hash(alg, 'abc');
    assert.equal(digest.alg, alg);
    assert.equal(toHex(fromB64u(digest.value)), expected, alg);
    assert.deepEqual(c.hash(alg, utf8('abc')), digest);
    assert.deepEqual(Object.keys(digest).sort(), ['alg', 'value']);
  }
});

test('hash: verification selects the algorithm from the value', () => {
  for (const alg of Object.keys(HASH_VECTORS) as HashAlgorithm[]) {
    const digest = c.hash(alg, 'receipt body');
    c.verifyDigest(digest, 'receipt body');
    assertCode(() => c.verifyDigest(digest, 'receipt body.'), 'integrity_failed', alg);
    assertCode(() => c.verifyDigest(flip(digest, 'value'), 'receipt body'), 'integrity_failed', alg);
  }
});

test('hash: unknown, mismatched and disallowed algorithms are refused', () => {
  const digest = c.hash('sha-256', 'x');
  assertCode(() => c.hash('md5' as HashAlgorithm, 'x'), 'algorithm_unsupported');
  assertCode(() => c.verifyDigest({ ...digest, alg: 'sha-1' as HashAlgorithm }, 'x'), 'algorithm_unsupported');
  // A SHA-256 value relabelled as SHA-512 has the wrong length for its label.
  assertCode(() => c.verifyDigest({ ...digest, alg: 'sha-512' }, 'x'), 'integrity_failed');
  assertCode(() => c.verifyDigest(digest, 'x', { allow: ['sha-512'] }), 'algorithm_not_allowed');
  c.verifyDigest(digest, 'x', { allow: ['sha-512', 'sha-256'] });
});

test('hash: malformed values are refused', () => {
  const digest = c.hash('sha-256', 'x');
  for (const bad of [null, 'sha-256', {}, { alg: 'sha-256' }, { alg: 'sha-256', value: 7 }, { alg: 'sha-256', value: 'not base64!' }]) {
    assertCode(() => c.verifyDigest(bad as unknown as Digest, 'x'), 'validation_failed', JSON.stringify(bad));
  }
  assertCode(() => c.verifyDigest({ ...digest, value: `${digest.value}=` }, 'x'), 'validation_failed');
});

test('hash: the compact text form round-trips and is strict', () => {
  const digest = c.hash('sha-256', 'abc');
  const text = c.formatDigest(digest);
  assert.equal(text, `sha-256:${digest.value}`);
  assert.deepEqual(c.parseDigest(text), digest);
  assertCode(() => c.parseDigest('sha-256'), 'validation_failed');
  assertCode(() => c.parseDigest('md5:AAAA'), 'algorithm_unsupported');
  assertCode(() => c.parseDigest('sha-256:AAAA'), 'validation_failed');
});

const MAC_VECTORS: Record<MacAlgorithm, string> = {
  'hmac-sha-256': 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
  'hmac-sha-512':
    '87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854',
};

test('mac: RFC 4231 test case 1', () => {
  for (const [alg, expected] of Object.entries(MAC_VECTORS) as [MacAlgorithm, string][]) {
    const key = c.importSecretKey({ alg, kid: 'rfc4231-1', bytes: hex('0b'.repeat(20)) });
    const tag = c.mac(key, 'Hi There');
    assert.equal(tag.alg, alg);
    assert.equal(tag.kid, 'rfc4231-1');
    assert.equal(toHex(fromB64u(tag.value)), expected);
    c.verifyMac(key, tag, 'Hi There');
  }
});

test('mac: round trip, tamper, wrong key and wrong algorithm', () => {
  for (const alg of Object.keys(MAC_VECTORS) as MacAlgorithm[]) {
    const key = c.generateSecretKey(alg);
    const other = c.generateSecretKey(alg, { kid: key.kid });
    const tag = c.mac(key, 'payload');
    assert.equal(tag.alg, alg);
    assert.equal(tag.kid, key.kid);
    c.verifyMac(key, tag, 'payload');
    c.verifyMac([c.generateSecretKey(alg), key], tag, 'payload');
    assertCode(() => c.verifyMac(key, tag, 'payloae'), 'integrity_failed', alg);
    assertCode(() => c.verifyMac(key, flip(tag, 'value'), 'payload'), 'integrity_failed', alg);
    assertCode(() => c.verifyMac(other, tag, 'payload'), 'integrity_failed', alg);
    assertCode(() => c.verifyMac(c.generateSecretKey(alg), tag, 'payload'), 'integrity_failed', `${alg} unknown kid`);
  }
  const key = c.generateSecretKey('hmac-sha-256');
  const tag = c.mac(key, 'payload');
  assertCode(() => c.verifyMac(key, { ...tag, alg: 'hmac-sha-512' }, 'payload'), 'algorithm_mismatch');
  assertCode(() => c.verifyMac(key, { ...tag, alg: 'hmac-md5' as MacAlgorithm }, 'payload'), 'algorithm_unsupported');
  assertCode(() => c.verifyMac(key, tag, 'payload', { allow: ['hmac-sha-512'] }), 'algorithm_not_allowed');
  // @ts-expect-error an encryption key is not a MAC key: refused by the compiler, and at run time
  assertCode(() => c.mac(c.generateSecretKey('aes-256-gcm'), 'payload'), 'algorithm_mismatch');
  assertCode(() => c.verifyMac(key, { ...tag, value: tag.value.slice(0, 8) }, 'payload'), 'integrity_failed');
});

test('kdf: RFC 5869 test case 1', () => {
  const okm = c.deriveBytes({
    alg: 'hkdf-sha-256',
    ikm: hex('0b'.repeat(22)),
    salt: hex('000102030405060708090a0b0c'),
    info: hex('f0f1f2f3f4f5f6f7f8f9'),
    length: 42,
  });
  assert.equal(toHex(okm), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
});

test('kdf: derived keys carry their algorithm, are deterministic and separated by info and salt', () => {
  const root = c.generateSecretKey('hkdf-sha-256');
  const derive = (info: string, salt = 'tenant-a') =>
    c.deriveKey({ alg: 'hkdf-sha-256', ikm: root, salt, info, derive: { alg: 'aes-256-gcm', kid: 'k1' } });
  const key = derive('field-encryption');
  assert.equal(key.alg, 'aes-256-gcm');
  assert.equal(key.kid, 'k1');
  const sealed = c.encrypt(key, 'hello');
  assert.equal(Buffer.from(c.decrypt(derive('field-encryption'), sealed)).toString(), 'hello');
  assertCode(() => c.decrypt(derive('other-purpose'), sealed), 'integrity_failed');
  assertCode(() => c.decrypt(derive('field-encryption', 'tenant-b'), sealed), 'integrity_failed');
  assert.equal(c.deriveBytes({ alg: 'hkdf-sha-512', ikm: utf8('input key material'), info: 'x', length: 64 }).length, 64);
});

test('kdf: wrong key use, unknown algorithm and bad lengths are refused', () => {
  const aead = c.generateSecretKey('aes-256-gcm');
  // @ts-expect-error an encryption key is not key-derivation input: refused by the compiler, and at run time
  assertCode(() => c.deriveBytes({ alg: 'hkdf-sha-256', ikm: aead, info: 'x', length: 32 }), 'algorithm_mismatch');
  assertCode(() => c.deriveBytes({ alg: 'pbkdf1' as 'hkdf-sha-256', ikm: utf8('k'), info: 'x', length: 32 }), 'algorithm_unsupported');
  assertCode(() => c.deriveBytes({ alg: 'hkdf-sha-256', ikm: utf8('k'), info: 'x', length: 0 }), 'validation_failed');
  assertCode(() => c.deriveBytes({ alg: 'hkdf-sha-256', ikm: utf8('k'), info: 'x', length: 255 * 32 + 1 }), 'validation_failed');
  assertCode(() => c.deriveBytes({ alg: 'hkdf-sha-256', ikm: new Uint8Array(0), info: 'x', length: 32 }), 'validation_failed');
});

test('random: lengths, uniqueness and bounds', () => {
  assert.equal(c.randomBytes(32).length, 32);
  assert.notDeepEqual(c.randomBytes(32), c.randomBytes(32));
  const tokens = new Set(Array.from({ length: 200 }, () => c.randomToken()));
  assert.equal(tokens.size, 200);
  for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assertCode(() => c.randomBytes(0), 'validation_failed');
  assertCode(() => c.randomBytes(1.5), 'validation_failed');
  assertCode(() => c.randomBytes(1 << 20), 'validation_failed');
});

test('constant-time equality compares content', () => {
  assert.equal(c.constantTimeEqual('abc', 'abc'), true);
  assert.equal(c.constantTimeEqual('abc', 'abd'), false);
  assert.equal(c.constantTimeEqual('abc', 'abcd'), false);
  assert.equal(c.constantTimeEqual(utf8('abc'), 'abc'), true);
  assert.equal(c.constantTimeEqual(new Uint8Array(0), ''), true);
});

test('secret keys: generated lengths, import rules and no accidental disclosure', () => {
  assert.equal(c.exportSecretKey(c.generateSecretKey('aes-256-gcm')).length, 32);
  assert.equal(c.exportSecretKey(c.generateSecretKey('chacha20-poly1305')).length, 32);
  assert.equal(c.exportSecretKey(c.generateSecretKey('hmac-sha-512')).length, 64);
  assertCode(() => c.importSecretKey({ alg: 'aes-256-gcm', bytes: new Uint8Array(16) }), 'validation_failed');
  assertCode(() => c.importSecretKey({ alg: 'hmac-sha-256', bytes: new Uint8Array(8) }), 'validation_failed');
  assertCode(() => c.importSecretKey({ alg: 'des' as 'aes-256-gcm', bytes: new Uint8Array(32) }), 'algorithm_unsupported');
  assertCode(() => c.generateSecretKey('aes-256-gcm', { kid: 'has space' }), 'validation_failed');
  const bytes = c.randomBytes(32);
  const key = c.importSecretKey({ alg: 'aes-256-gcm', kid: 'k', bytes });
  assert.deepEqual(c.exportSecretKey(key), bytes);
  assert.deepEqual(JSON.parse(JSON.stringify(key)), { alg: 'aes-256-gcm', kid: 'k' });
  assert.notEqual(c.generateSecretKey('aes-256-gcm').kid, c.generateSecretKey('aes-256-gcm').kid);
});

test('a password for PostgreSQL: the exchange of RFC 7677 ends with the signature that is written there', () => {
  const made = postgresPasswordVerifier('pencil', new Uint8Array(Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64')));
  const [scheme, salt, keys = ''] = made.split('$');
  assert.deepEqual([scheme, salt], ['SCRAM-SHA-256', '4096:W22ZaJ0SNY7soEsUEjb6gQ==']);
  const nonce = 'rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
  const said = `n=user,r=rOprNGfwEbeRWgbNEkqO,r=${nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=${nonce}`;
  const [stored = '', server = ''] = keys.split(':').map((key) => Buffer.from(key, 'base64'));
  const signed = (key: Uint8Array): Buffer => Buffer.from(c.mac(c.importSecretKey({ alg: 'hmac-sha-256', kid: 'rfc7677', bytes: new Uint8Array(key) }), said).value, 'base64url');
  assert.equal(signed(server as Buffer).toString('base64'), '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=');
  // The proof of the client, taken with its signature, gives the key whose digest is kept.
  const proof = Buffer.from('dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=', 'base64');
  const signature = signed(stored as Buffer);
  assert.equal(Buffer.from(c.hash('sha-256', new Uint8Array(proof.map((byte, index) => byte ^ (signature[index] as number)))).value, 'base64url').toString('base64'), (stored as Buffer).toString('base64'));
  assert.notEqual(postgresPasswordVerifier('pencil'), postgresPasswordVerifier('pencil'), 'a salt of its own each time');
  assertCode(() => postgresPasswordVerifier('p\u00e4ssword'), 'validation_failed');
});
