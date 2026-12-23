import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry as c, type Ciphertext, type CompositeSignature, type Digest, type MacTag, type Signature } from '../src/index.js';
import { STORED } from './fixtures/stored-values.js';
import { assertCode, hex, postQuantumExpected } from './helpers.js';

/**
 * Algorithm rotation without data migration: these values were written by an earlier build and are
 * read back from their stored JSON. Adding an algorithm, or changing a default, must leave all of
 * them verifiable. If this test fails, stored data in the field has become unreadable.
 */
const message = STORED.message;
const keyBytes = hex(STORED.secretKeyHex);
const edPublic = c.importPublicKey(STORED.edPublic);

test('stored digests and MAC tags still verify', () => {
  c.verifyDigest(STORED.digest as Digest, message);
  c.verifyDigest(STORED.digestSha3 as Digest, message);
  assert.deepEqual(c.hash('sha-256', message), STORED.digest);
  const key = c.importSecretKey({ alg: 'hmac-sha-256', kid: 'golden-mac', bytes: keyBytes });
  c.verifyMac(key, STORED.mac as MacTag, message);
  assertCode(() => c.verifyMac(key, STORED.mac as MacTag, `${message}!`), 'integrity_failed');
});

test('stored Ed25519 signatures still verify, and signing is unchanged', () => {
  c.verify(STORED.edSignature as Signature, message, edPublic);
  assert.deepEqual(c.sign(c.importPrivateKey(STORED.edPrivate), message), STORED.edSignature);
  assert.deepEqual(c.verifyComposite(STORED.edComposite as CompositeSignature, message, edPublic, { require: ['ed25519'] }).verified, ['ed25519']);
  assert.deepEqual(c.signComposite([c.importPrivateKey(STORED.edPrivate)], message), STORED.edComposite);
  assertCode(() => c.verify(STORED.edSignature as Signature, `${message}!`, edPublic), 'signature_invalid');
});

test('stored ciphertexts still decrypt', () => {
  for (const [alg, stored] of [['aes-256-gcm', STORED.aesGcm], ['chacha20-poly1305', STORED.chacha]] as const) {
    const key = c.importSecretKey({ alg, kid: stored.kid, bytes: keyBytes });
    assert.equal(Buffer.from(c.decrypt(key, stored as Ciphertext, { aad: 'tenant=demo-shop' })).toString(), message);
    assertCode(() => c.decrypt(key, stored as Ciphertext, { aad: 'tenant=demo-hotel' }), 'integrity_failed');
  }
});

test('stored ML-DSA-65 and dual signatures still verify where the runtime has the algorithm', () => {
  const dual = STORED.dualComposite as CompositeSignature;
  if (!postQuantumExpected(c, 'ml-dsa-65')) {
    assertCode(() => c.importPublicKey(STORED.pqPublic), 'algorithm_unsupported');
    assert.deepEqual(c.verifyComposite(dual, message, edPublic, { require: ['ed25519'] }), { verified: ['ed25519'], unverified: ['ml-dsa-65'] });
    assertCode(() => c.verifyComposite(dual, message, edPublic, { require: ['ed25519', 'ml-dsa-65'] }), 'algorithm_unsupported');
    return;
  }
  const pqPublic = c.importPublicKey(STORED.pqPublic);
  c.verify(STORED.pqSignature as Signature, message, pqPublic);
  const result = c.verifyComposite(dual, message, [edPublic, pqPublic], { require: ['ed25519', 'ml-dsa-65'] });
  assert.deepEqual(result, { verified: ['ed25519', 'ml-dsa-65'], unverified: [] });
  assertCode(() => c.verifyComposite(dual, `${message}!`, [edPublic, pqPublic], { require: ['ed25519', 'ml-dsa-65'] }), 'signature_invalid');
});

test('the capability report lists every algorithm, and the two that are always required are available', () => {
  const report = c.capabilities();
  assert.deepEqual(
    report.algorithms.map((item) => `${item.kind}:${item.id}`),
    [
      'hash:sha-256',
      'hash:sha-512',
      'hash:sha3-256',
      'hash:sha3-512',
      'mac:hmac-sha-256',
      'mac:hmac-sha-512',
      'kdf:hkdf-sha-256',
      'kdf:hkdf-sha-512',
      'signature:ed25519',
      'signature:ml-dsa-65',
      'verification:rsa-pkcs1-sha-256',
      'verification:rsa-pss-sha-256',
      'verification:ecdsa-p256-sha-256',
      'aead:aes-256-gcm',
      'aead:chacha20-poly1305',
      'kem:ml-kem-768',
    ],
  );
  assert.ok(c.isAvailable('ed25519') && c.isAvailable('aes-256-gcm') && c.isAvailable('sha-256'));
  assert.equal(c.isAvailable('rot13'), false);
  assert.deepEqual(report.algorithms.filter((item) => item.postQuantum).map((item) => item.id), ['ml-dsa-65', 'ml-kem-768']);
  assert.equal(report.notices.length, report.algorithms.filter((item) => !item.available).length);
  assert.equal(report.postQuantum.signature, postQuantumExpected(c, 'ml-dsa-65'));
  assert.equal(report.postQuantum.kem, postQuantumExpected(c, 'ml-kem-768'));
  assert.ok(Object.isFrozen(report) && Object.isFrozen(report.algorithms));
  assert.throws(() => (c as { hash: unknown }).hash = null, TypeError);
});
