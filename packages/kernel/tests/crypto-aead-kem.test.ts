import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry as c, type AeadAlgorithm, type Ciphertext, type KemAlgorithm } from '../src/index.js';
import { assertCode, flip, fromB64u, postQuantumExpected, utf8 } from './helpers.js';

const AEADS: AeadAlgorithm[] = ['aes-256-gcm', 'chacha20-poly1305'];
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8');

test('aead: round trip with and without associated data; outputs are tagged', () => {
  for (const alg of AEADS) {
    const key = c.generateSecretKey(alg);
    const sealed = c.encrypt(key, 'card ending 4242', { aad: 'tenant=demo-shop;field=note' });
    assert.equal(sealed.alg, alg);
    assert.equal(sealed.kid, key.kid);
    assert.equal(fromB64u(sealed.nonce).length, 12);
    assert.equal(fromB64u(sealed.tag).length, 16);
    assert.deepEqual(Object.keys(sealed).sort(), ['alg', 'ciphertext', 'kid', 'nonce', 'tag']);
    assert.equal(text(c.decrypt(key, sealed, { aad: 'tenant=demo-shop;field=note' })), 'card ending 4242');
    assert.equal(text(c.decrypt(key, c.encrypt(key, utf8('no aad')))), 'no aad');
    assert.equal(c.decrypt(key, c.encrypt(key, '')).length, 0);
    assert.equal(text(c.decrypt(key, JSON.parse(JSON.stringify(sealed)) as Ciphertext, { aad: 'tenant=demo-shop;field=note' })), 'card ending 4242');
  }
});

test('aead: every encryption uses a fresh nonce', () => {
  for (const alg of AEADS) {
    const key = c.generateSecretKey(alg);
    const sealed = Array.from({ length: 300 }, () => c.encrypt(key, 'same plaintext'));
    assert.equal(new Set(sealed.map((value) => value.nonce)).size, 300);
    assert.equal(new Set(sealed.map((value) => value.ciphertext)).size, 300);
  }
});

test('aead: tampering with ciphertext, nonce, tag, associated data or key id is rejected', () => {
  for (const alg of AEADS) {
    const key = c.generateSecretKey(alg);
    const sealed = c.encrypt(key, 'secret note', { aad: 'ctx' });
    for (const field of ['ciphertext', 'nonce', 'tag'] as const) {
      assertCode(() => c.decrypt(key, flip(sealed, field), { aad: 'ctx' }), 'integrity_failed', `${alg} ${field}`);
    }
    assertCode(() => c.decrypt(key, sealed, { aad: 'ctx2' }), 'integrity_failed', `${alg} aad`);
    assertCode(() => c.decrypt(key, sealed), 'integrity_failed', `${alg} missing aad`);
    const renamed = c.importSecretKey({ alg, kid: 'other-id', bytes: c.exportSecretKey(key) });
    assertCode(() => c.decrypt(renamed, { ...sealed, kid: 'other-id' }, { aad: 'ctx' }), 'integrity_failed', `${alg} kid`);
    assertCode(() => c.decrypt(key, { ...sealed, tag: sealed.tag.slice(0, 16) }, { aad: 'ctx' }), 'integrity_failed', `${alg} short tag`);
    assertCode(() => c.decrypt(key, { ...sealed, nonce: sealed.nonce.slice(0, 8) }, { aad: 'ctx' }), 'integrity_failed', `${alg} short nonce`);
    assertCode(() => c.decrypt(c.generateSecretKey(alg, { kid: key.kid }), sealed, { aad: 'ctx' }), 'integrity_failed', `${alg} wrong key`);
    assertCode(() => c.decrypt(c.generateSecretKey(alg), sealed, { aad: 'ctx' }), 'integrity_failed', `${alg} unknown kid`);
  }
});

test('aead: wrong, unknown and disallowed algorithms are refused', () => {
  const key = c.generateSecretKey('aes-256-gcm');
  const sealed = c.encrypt(key, 'x');
  assertCode(() => c.decrypt(key, { ...sealed, alg: 'chacha20-poly1305' }), 'algorithm_mismatch');
  assertCode(() => c.decrypt(key, { ...sealed, alg: 'aes-128-cbc' as AeadAlgorithm }), 'algorithm_unsupported');
  assertCode(() => c.decrypt(key, sealed, { allow: ['chacha20-poly1305'] }), 'algorithm_not_allowed');
  // @ts-expect-error a MAC key is not an encryption key: refused by the compiler, and at run time
  assertCode(() => c.encrypt(c.generateSecretKey('hmac-sha-256'), 'x'), 'algorithm_mismatch');
  assertCode(() => c.decrypt(key, { ...sealed, tag: 5 } as unknown as Ciphertext), 'validation_failed');
  assert.equal(text(c.decrypt([c.generateSecretKey('chacha20-poly1305'), key], sealed, { allow: ['aes-256-gcm'] })), 'x');
});

test('kem: ML-KEM-768 round trip when the runtime has it, otherwise a recorded notice and a closed door', () => {
  const alg: KemAlgorithm = 'ml-kem-768';
  const entry = c.capabilities().algorithms.find((item) => item.id === alg);
  assert.ok(entry, 'the report lists ml-kem-768 either way');
  if (!postQuantumExpected(c, alg)) {
    assert.equal(entry.available, false);
    assert.ok(entry.notice && c.capabilities().notices.includes(entry.notice));
    assertCode(() => c.generateKemKeyPair(alg), 'algorithm_unsupported');
    return;
  }
  assert.equal(entry.available, true);
  const pair = c.generateKemKeyPair(alg);
  const { encapsulation, sharedSecret } = c.encapsulate(pair.publicKey);
  assert.equal(encapsulation.alg, alg);
  assert.equal(encapsulation.kid, pair.publicKey.kid);
  assert.equal(fromB64u(encapsulation.ciphertext).length, 1088);
  assert.equal(sharedSecret.alg, 'hkdf-sha-256');
  const received = c.decapsulate(pair.privateKey, JSON.parse(JSON.stringify(encapsulation)));
  assert.deepEqual(c.exportSecretKey(received), c.exportSecretKey(sharedSecret));
  assert.equal(c.exportSecretKey(received).length, 32);

  // The shared secret is key-derivation input only; an encryption key is derived from it.
  const derive = (secret: typeof sharedSecret) =>
    c.deriveKey({ alg: 'hkdf-sha-256', ikm: secret, info: 'wrap', derive: { alg: 'aes-256-gcm', kid: 'wrap-1' } });
  assertCode(() => c.encrypt(sharedSecret as never, 'x'), 'algorithm_mismatch');
  assert.equal(text(c.decrypt(derive(received), c.encrypt(derive(sharedSecret), 'data key'))), 'data key');

  // ML-KEM rejects implicitly: a changed ciphertext yields a different secret, never the right one.
  const tampered = c.decapsulate(pair.privateKey, flip(encapsulation, 'ciphertext'));
  assert.notDeepEqual(c.exportSecretKey(tampered), c.exportSecretKey(sharedSecret));
  const other = c.generateKemKeyPair(alg, { kid: pair.publicKey.kid });
  assert.notDeepEqual(c.exportSecretKey(c.decapsulate(other.privateKey, encapsulation)), c.exportSecretKey(sharedSecret));

  assertCode(() => c.decapsulate(c.generateKemKeyPair(alg).privateKey, encapsulation), 'integrity_failed', 'unknown kid');
  assertCode(() => c.decapsulate(pair.privateKey, { ...encapsulation, ciphertext: encapsulation.ciphertext.slice(0, 40) }), 'integrity_failed');
  assertCode(() => c.decapsulate(pair.privateKey, { ...encapsulation, alg: 'ml-kem-512' as KemAlgorithm }), 'algorithm_unsupported');
  assertCode(() => c.decapsulate(pair.privateKey, encapsulation, { allow: [] }), 'algorithm_not_allowed');
  assertCode(() => c.generateKemKeyPair('rsa-kem' as KemAlgorithm), 'algorithm_unsupported');
});

test('kem: keys survive export and import, and a signature key is not a KEM key', () => {
  if (!postQuantumExpected(c, 'ml-kem-768')) {
    assertCode(() => c.generateKemKeyPair('ml-kem-768'), 'algorithm_unsupported');
    return;
  }
  const pair = c.generateKemKeyPair('ml-kem-768');
  const publicKey = c.importPublicKey(JSON.parse(JSON.stringify(c.exportPublicKey(pair.publicKey))));
  const privateKey = c.importPrivateKey(c.exportPrivateKey(pair.privateKey));
  assert.equal(publicKey.alg, 'ml-kem-768');
  assert.equal(publicKey.kid, pair.publicKey.kid);
  const { encapsulation, sharedSecret } = c.encapsulate(publicKey as typeof pair.publicKey);
  assert.deepEqual(c.exportSecretKey(c.decapsulate(privateKey as typeof pair.privateKey, encapsulation)), c.exportSecretKey(sharedSecret));
  const signing = c.generateSigningKeyPair('ed25519');
  assertCode(() => c.encapsulate(signing.publicKey as never), 'algorithm_mismatch');
  assertCode(() => c.decapsulate(signing.privateKey as never, { ...encapsulation, kid: signing.privateKey.kid }), 'algorithm_mismatch');
});
