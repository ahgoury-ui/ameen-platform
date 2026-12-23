import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JOSE_ALGORITHMS, cryptoRegistry as c, type JoseAlgorithm, type Signature, type VerificationAlgorithm } from '../src/index.js';
import { JOSE } from './fixtures/jose-values.js';
import { assertCode, flip, postQuantumExpected } from './helpers.js';

test('keys are selected by id and algorithm: two algorithms may share one key id', () => {
  const ed = c.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' });
  const edSignature = c.sign(ed.privateKey, 'm');
  if (postQuantumExpected(c, 'ml-dsa-65')) {
    const pq = c.generateSigningKeyPair('ml-dsa-65', { kid: 'ledger-2026' });
    const pqSignature = c.sign(pq.privateKey, 'm');
    for (const keys of [[ed.publicKey, pq.publicKey], [pq.publicKey, ed.publicKey]]) {
      c.verify(edSignature, 'm', keys);
      c.verify(pqSignature, 'm', keys);
      const dual = c.signComposite([ed.privateKey, pq.privateKey], 'checkpoint');
      assert.deepEqual(c.verifyComposite(dual, 'checkpoint', keys, { require: ['ed25519', 'ml-dsa-65'] }).verified, ['ed25519', 'ml-dsa-65']);
    }
    // The id exists, but only under another algorithm: that is a mismatch, not an unknown key.
    assertCode(() => c.verify(pqSignature, 'm', [ed.publicKey]), 'algorithm_mismatch');
  }
  const aes = c.generateSecretKey('aes-256-gcm', { kid: 'tenant-key' });
  const chacha = c.generateSecretKey('chacha20-poly1305', { kid: 'tenant-key' });
  for (const keys of [[aes, chacha], [chacha, aes]]) {
    assert.equal(Buffer.from(c.decrypt(keys, c.encrypt(aes, 'a'))).toString(), 'a');
    assert.equal(Buffer.from(c.decrypt(keys, c.encrypt(chacha, 'b'))).toString(), 'b');
  }
  const mac256 = c.generateSecretKey('hmac-sha-256', { kid: 'mac' });
  const mac512 = c.generateSecretKey('hmac-sha-512', { kid: 'mac' });
  c.verifyMac([mac512, mac256], c.mac(mac256, 'x'), 'x');
  c.verifyMac([mac256, mac512], c.mac(mac512, 'x'), 'x');
  assertCode(() => c.verify(edSignature, 'm', c.generateSigningKeyPair('ed25519').publicKey), 'signature_invalid', 'unknown id');
});

test('derived keys depend on the target algorithm and the purpose', () => {
  const root = c.generateSecretKey('hkdf-sha-256');
  const bytes = (alg: 'aes-256-gcm' | 'chacha20-poly1305' | 'hmac-sha-256', info: string): string =>
    Buffer.from(c.exportSecretKey(c.deriveKey({ alg: 'hkdf-sha-256', ikm: root, salt: 'tenant-a', info, derive: { alg } }))).toString('hex');
  const all = [bytes('aes-256-gcm', 'fields'), bytes('chacha20-poly1305', 'fields'), bytes('hmac-sha-256', 'fields'), bytes('aes-256-gcm', 'transcripts')];
  assert.equal(new Set(all).size, 4);
  assert.equal(bytes('aes-256-gcm', 'fields'), all[0]);
  // Never the plain HKDF output for the same inputs: the raw path stays separate.
  const raw = Buffer.from(c.deriveBytes({ alg: 'hkdf-sha-256', ikm: root, salt: 'tenant-a', info: 'fields', length: 32 })).toString('hex');
  assert.ok(!all.includes(raw));
  assertCode(() => c.deriveKey({ alg: 'hkdf-sha-256', ikm: root, derive: { alg: 'aes-256-gcm' } }), 'validation_failed', 'no purpose');
  assertCode(() => c.deriveKey({ alg: 'hkdf-sha-256', ikm: root, info: '', derive: { alg: 'aes-256-gcm' } }), 'validation_failed', 'empty purpose');
});

const token = (alg: JoseAlgorithm, kid: string, value: string): Signature => ({ alg: JOSE_ALGORITHMS[alg], kid, value });

test('JOSE: the published vectors verify (RFC 7515 A.2 and A.3, RFC 8037 A.4)', () => {
  const cases = [['RS256', JOSE.rs], ['ES256', JOSE.es], ['EdDSA', JOSE.ed]] as const;
  for (const [name, fixture] of cases) {
    const key = c.importPublicJwk(fixture.jwk, name, { kid: 'rfc' });
    assert.equal(key.alg, JOSE_ALGORITHMS[name]);
    const signature = token(name, 'rfc', fixture.signature);
    c.verify(signature, fixture.input, key, { allow: [JOSE_ALGORITHMS[name]] });
    assertCode(() => c.verify(signature, `${fixture.input}x`, key), 'signature_invalid', name);
    assertCode(() => c.verify(flip(signature, 'value'), fixture.input, key), 'signature_invalid', name);
    const stored = c.importPublicKey(c.exportPublicKey(key));
    c.verify(signature, fixture.input, stored);
  }
});

test('JOSE: PS256 verifies with a digest-length salt only; an ECDSA value is r||s, never DER', () => {
  const key = c.importPublicJwk(JOSE.ps.jwk, 'PS256');
  assert.equal(key.kid, 'fixture-ps');
  c.verify(token('PS256', 'fixture-ps', JOSE.ps.signature), JOSE.ps.input, key);
  assertCode(() => c.verify(token('PS256', 'fixture-ps', JOSE.psLongSaltSignature), JOSE.ps.input, key), 'signature_invalid', 'other salt length');
  const es = c.importPublicJwk(JOSE.esDer.jwk, 'ES256', { kid: 'es' });
  assertCode(() => c.verify(token('ES256', 'es', JOSE.esDer.signatureDer), JOSE.generatedInput, es), 'signature_invalid', 'DER encoding');
});

test('JOSE: algorithm confusion is refused', () => {
  // One RSA key, signed with PKCS #1 v1.5: it verifies only under the algorithm the key was imported for.
  const asPs = c.importPublicJwk(JOSE.ps.jwk, 'PS256');
  const asRs = c.importPublicJwk(JOSE.ps.jwk, 'RS256');
  const pkcs1 = token('RS256', 'fixture-ps', JOSE.rsSignatureByPsKey);
  c.verify(pkcs1, JOSE.generatedInput, asRs);
  assertCode(() => c.verify(pkcs1, JOSE.generatedInput, asPs), 'algorithm_mismatch');
  assertCode(() => c.verify({ ...pkcs1, alg: 'rsa-pss-sha-256' }, JOSE.generatedInput, asPs), 'signature_invalid');
  assertCode(() => c.verify(pkcs1, JOSE.generatedInput, asRs, { allow: ['ecdsa-p256-sha-256', 'ed25519'] }), 'algorithm_not_allowed');
  // Names that must never map to anything: no signature, and the symmetric family.
  for (const name of ['none', 'None', 'NONE', 'HS256', 'HS512', 'RS512', 'ES384', 'rs256', '', undefined, null, 7]) {
    assertCode(() => c.fromJoseAlgorithm(name), 'algorithm_unsupported', String(name));
  }
  assert.deepEqual({ ...JOSE_ALGORITHMS }, { RS256: 'rsa-pkcs1-sha-256', PS256: 'rsa-pss-sha-256', ES256: 'ecdsa-p256-sha-256', EdDSA: 'ed25519' });
  // An HMAC "signature" keyed with the public key cannot even be expressed: MAC tags and signatures are different values and keys.
  const macKey = c.importSecretKey({ alg: 'hmac-sha-256', kid: 'rfc', bytes: Buffer.from(JOSE.rs.jwk.n, 'base64url') });
  const forged = c.mac(macKey, JOSE.rs.input);
  const rsKey = c.importPublicJwk(JOSE.rs.jwk, 'RS256', { kid: 'rfc' });
  assertCode(() => c.verify(forged as unknown as Signature, JOSE.rs.input, rsKey), 'algorithm_unsupported');
});

test('JOSE: keys are validated strictly against the algorithm', () => {
  const rs = JOSE.rs.jwk;
  const es = JOSE.es.jwk;
  const cases: [string, unknown, JoseAlgorithm, 'validation_failed' | 'algorithm_mismatch'][] = [
    ['RSA key for ES256', rs, 'ES256', 'algorithm_mismatch'],
    ['EC key for RS256', es, 'RS256', 'algorithm_mismatch'],
    ['EC key for EdDSA', es, 'EdDSA', 'algorithm_mismatch'],
    ['P-384 key for ES256', JOSE.p384Jwk, 'ES256', 'algorithm_mismatch'],
    ['declared for another algorithm', { ...rs, alg: 'PS256' }, 'RS256', 'algorithm_mismatch'],
    ['1024-bit RSA', JOSE.weakRsaJwk, 'RS256', 'validation_failed'],
    ['small exponent', { ...rs, e: 'Aw' }, 'RS256', 'validation_failed'],
    ['encryption key', { ...rs, use: 'enc' }, 'RS256', 'validation_failed'],
    ['no verify operation', { ...rs, key_ops: ['sign'] }, 'RS256', 'validation_failed'],
    ['private material', { ...rs, d: 'AQAB' }, 'RS256', 'validation_failed'],
    ['symmetric material', { ...rs, k: 'AQAB' }, 'RS256', 'validation_failed'],
    ['missing modulus', { kty: 'RSA', e: 'AQAB' }, 'RS256', 'validation_failed'],
    ['padded base64', { ...rs, e: 'AQAB==' }, 'RS256', 'validation_failed'],
    ['short coordinate', { ...es, y: 'AQAB' }, 'ES256', 'validation_failed'],
    ['point not on the curve', { ...es, y: es.x }, 'ES256', 'validation_failed'],
    ['numeric kid', { ...rs, kid: 7 }, 'RS256', 'validation_failed'],
    ['not an object', 'jwk', 'RS256', 'validation_failed'],
    ['null', null, 'RS256', 'validation_failed'],
    ['array', [rs], 'RS256', 'validation_failed'],
  ];
  for (const [label, jwk, alg, code] of cases) assertCode(() => c.importPublicJwk(jwk, alg), code, label);
  assertCode(() => c.importPublicJwk(rs, 'HS256' as JoseAlgorithm), 'algorithm_unsupported');
  // The same rules hold for a key that arrives in its stored form.
  assertCode(() => c.importPublicKey({ alg: 'rsa-pkcs1-sha-256', spki: JOSE.weakRsaSpki }), 'validation_failed', '1024-bit RSA as SPKI');
  assertCode(() => c.importPublicKey({ alg: 'ecdsa-p256-sha-256', spki: JOSE.p384Spki }), 'algorithm_mismatch', 'P-384 as SPKI');
  assertCode(() => c.importPublicKey({ alg: 'ecdsa-p256-sha-256', spki: c.exportPublicKey(c.importPublicJwk(rs, 'RS256')).spki }), 'algorithm_mismatch', 'RSA labelled as EC');
  c.importPublicJwk({ ...rs, alg: 'RS256', use: 'sig', key_ops: ['verify'], kid: 'declared' }, 'RS256');
  assert.equal(c.importPublicJwk({ ...rs, kid: 'declared' }, 'RS256').kid, 'declared');
  assert.equal(c.importPublicJwk(rs, 'RS256').kid, c.importPublicJwk(rs, 'PS256').kid);
});

test('the verify-only algorithms cannot generate keys, sign or hold private keys', () => {
  const verifyOnly: VerificationAlgorithm[] = ['rsa-pkcs1-sha-256', 'rsa-pss-sha-256', 'ecdsa-p256-sha-256'];
  for (const alg of verifyOnly) {
    assert.equal(c.isAvailable(alg), true, alg);
    // @ts-expect-error a verify-only algorithm has no key generation
    assertCode(() => c.generateSigningKeyPair(alg), 'algorithm_unsupported', alg);
    // @ts-expect-error a verify-only algorithm has no private keys
    assertCode(() => c.importPrivateKey({ alg, pkcs8: 'AAAA' }), 'algorithm_unsupported', alg);
  }
  const key = c.importPublicJwk(JOSE.rs.jwk, 'RS256');
  // @ts-expect-error a public key cannot sign, whatever its algorithm
  assert.throws(() => c.sign(key, 'm'));
  const ed = c.generateSigningKeyPair('ed25519');
  const composite = c.signComposite([ed.privateKey], 'm');
  const withForeign = { ...composite, signatures: [...composite.signatures, token('RS256', 'rfc', JOSE.rs.signature)] };
  assertCode(() => c.verifyComposite(withForeign, 'm', [ed.publicKey, key], { require: ['ed25519'] }), 'signature_invalid');
});
