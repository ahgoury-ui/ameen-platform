/**
 * Keys and key ids that come from outside: an identity provider's published keys, and the values
 * that name them. Whoever publishes them chooses every byte, so sizes are bounded before any work is
 * done and a key that would make forgery easy is refused in every format it can arrive in.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JOSE_ALGORITHMS, cryptoRegistry as c, type CompositeSignature, type Digest, type JoseAlgorithm, type MacTag, type Signature } from '../src/index.js';
import { JOSE } from './fixtures/jose-values.js';
import { WEAK_KEYS } from './fixtures/weak-keys.js';
import { assertCode, b64u, postQuantumExpected } from './helpers.js';

const token = (alg: JoseAlgorithm, kid: string, value: string): Signature => ({ alg: JOSE_ALGORITHMS[alg], kid, value });
const viaJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const PROVIDER_KEY_IDS = [
  '1234example=',
  'abc/def+ghi=',
  'a:b:c',
  'key with spaces',
  'ключ-١٢٣-鍵-🔑',
  '{"alg":"none"}',
  '../../etc,;|&<>\'"\\',
  'x'.repeat(256),
];

const REFUSED_KEY_IDS: [string, unknown][] = [
  ['empty', ''],
  ['too long', 'x'.repeat(257)],
  ['line feed', 'a\nb'],
  ['carriage return', 'a\rb'],
  ['tab', 'a\tb'],
  ['NUL', 'a\u0000b'],
  ['escape', 'a\u001bb'],
  ['DEL', 'a\u007fb'],
  ['C1 control', 'a\u0085b'],
  ['line separator', 'a\u2028b'],
  ['paragraph separator', 'a\u2029b'],
  ['lone high surrogate', 'a\ud800'],
  ['lone low surrogate', '\udc00a'],
  ['number', 7],
  ['object', { toString: () => 'kid' }],
  ['null', null],
];

test('key ids from an identity provider: any printable text works end to end, import to verify', () => {
  const cases = [['RS256', JOSE.rs], ['ES256', JOSE.es], ['EdDSA', JOSE.ed]] as const;
  for (const kid of PROVIDER_KEY_IDS) {
    for (const [name, fixture] of cases) {
      const key = c.importPublicJwk({ ...fixture.jwk, kid }, name);
      assert.equal(key.kid, kid);
      const signature = viaJson(token(name, kid, fixture.signature));
      c.verify(signature, fixture.input, key);
      // Through storage and back: the stored form is JSON, which carries any such id unchanged.
      const stored = viaJson(c.exportPublicKey(key));
      assert.equal(stored.kid, kid);
      const again = c.importPublicKey(stored);
      assert.equal(again.kid, kid);
      c.verify(signature, fixture.input, [c.importPublicJwk(fixture.jwk, name, { kid: 'another' }), again]);
      assert.deepEqual(viaJson(again), { alg: JOSE_ALGORITHMS[name], kid });
    }
  }
});

test('key ids are compared exactly: no trimming, no case folding, no Unicode normalisation', () => {
  const composed = 'caf\u00e9';
  const decomposed = 'cafe\u0301';
  const key = c.importPublicJwk({ ...JOSE.ed.jwk, kid: composed }, 'EdDSA');
  c.verify(token('EdDSA', composed, JOSE.ed.signature), JOSE.ed.input, key);
  for (const other of [decomposed, `${composed} `, ` ${composed}`, 'CAF\u00c9', 'caf']) {
    assertCode(() => c.verify(token('EdDSA', other, JOSE.ed.signature), JOSE.ed.input, key), 'signature_invalid', JSON.stringify(other));
  }
});

test('key ids that could not be stored or compared unambiguously are refused everywhere', () => {
  const key = c.importPublicJwk(JOSE.ed.jwk, 'EdDSA', { kid: 'good' });
  const stored = c.exportPublicKey(key);
  for (const [label, kid] of REFUSED_KEY_IDS) {
    assertCode(() => c.importPublicJwk({ ...JOSE.ed.jwk, kid }, 'EdDSA'), 'validation_failed', `JWK member: ${label}`);
    assertCode(() => c.importPublicJwk(JOSE.ed.jwk, 'EdDSA', { kid: kid as string }), 'validation_failed', `option: ${label}`);
    assertCode(() => c.importPublicKey({ ...stored, kid: kid as string }), 'validation_failed', `stored key: ${label}`);
    assertCode(() => c.verify({ ...token('EdDSA', 'good', JOSE.ed.signature), kid: kid as string }, JOSE.ed.input, key), 'validation_failed', `signature: ${label}`);
    const composite = { alg: 'composite-v1', signatures: [{ alg: 'ed25519', kid, value: JOSE.ed.signature }] } as unknown as CompositeSignature;
    assertCode(() => c.verifyComposite(composite, 'm', key, { require: ['ed25519'] }), 'validation_failed', `composite: ${label}`);
  }
  // A JWK without a kid still gets the id derived from the key.
  assert.match(c.importPublicJwk(JOSE.ed.jwk, 'EdDSA').kid, /^[A-Za-z0-9_-]{22}$/);
  // A composite component may name a foreign key id: it gets as far as the key lookup.
  const foreign = { alg: 'composite-v1', signatures: [{ alg: 'ed25519', kid: 'abc/def+ghi=', value: JOSE.ed.signature }] } as CompositeSignature;
  assertCode(() => c.verifyComposite(foreign, 'm', key, { require: ['ed25519'] }), 'signature_invalid', 'composite with a foreign id');
});

test('the platform’s own keys keep the plain id alphabet, and so do the values that name them', () => {
  for (const kid of ['a/b', 'a b', 'a+b=', 'ключ', 'x'.repeat(129), '']) {
    assertCode(() => c.generateSecretKey('aes-256-gcm', { kid }), 'validation_failed', kid);
    assertCode(() => c.importSecretKey({ alg: 'hmac-sha-256', kid, bytes: new Uint8Array(32) }), 'validation_failed', kid);
    assertCode(() => c.generateSigningKeyPair('ed25519', { kid }), 'validation_failed', kid);
    const pair = c.generateSigningKeyPair('ed25519');
    assertCode(() => c.importPrivateKey({ ...c.exportPrivateKey(pair.privateKey), kid }), 'validation_failed', kid);
    const macKey = c.generateSecretKey('hmac-sha-256', { kid: 'mac' });
    assertCode(() => c.verifyMac(macKey, { ...c.mac(macKey, 'x'), kid }, 'x'), 'validation_failed', kid);
    const aeadKey = c.generateSecretKey('aes-256-gcm', { kid: 'aead' });
    assertCode(() => c.decrypt(aeadKey, { ...c.encrypt(aeadKey, 'x'), kid }), 'validation_failed', kid);
  }
  if (postQuantumExpected(c, 'ml-kem-768')) {
    const pair = c.generateKemKeyPair('ml-kem-768');
    const renamed = c.importPublicKey({ ...c.exportPublicKey(pair.publicKey), kid: 'abc/def+ghi=' });
    // An encapsulation names the private key that opens it, which is always one of the platform's own.
    assertCode(() => c.encapsulate(renamed), 'validation_failed', 'encapsulating to a foreign id');
    const { encapsulation } = c.encapsulate(pair.publicKey);
    assertCode(() => c.decapsulate(pair.privateKey, { ...encapsulation, kid: 'abc/def+ghi=' }), 'validation_failed', 'encapsulation naming a foreign id');
  }
});

const bytesOf = (length: number, first: number): Uint8Array => {
  const bytes = new Uint8Array(length).fill(0xa5);
  bytes[0] = first;
  bytes[length - 1] = 0x01;
  return bytes;
};

function quickly(label: string, run: () => void): void {
  const started = performance.now();
  run();
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 500, `${label} took ${Math.round(elapsed)} ms`);
}

test('JOSE: an oversized modulus or exponent is refused at once, before any arithmetic', () => {
  const rs = JOSE.rs.jwk;
  const huge = b64u(bytesOf(200_000, 0x80));
  for (const alg of ['RS256', 'PS256'] as const) {
    quickly(`${alg} 200 KB modulus`, () => assertCode(() => c.importPublicJwk({ ...rs, n: huge }, alg), 'validation_failed', alg));
    quickly(`${alg} 200 KB exponent`, () => assertCode(() => c.importPublicJwk({ ...rs, e: huge }, alg), 'validation_failed', alg));
  }
  quickly('50 MB modulus', () => assertCode(() => c.importPublicJwk({ ...rs, n: 'A'.repeat(50_000_000) }, 'RS256'), 'validation_failed'));
  // The bounds themselves: 8192 bits is accepted (with or without one leading zero byte), more is not.
  assert.equal(c.importPublicJwk({ ...rs, n: b64u(bytesOf(1024, 0x80)) }, 'RS256').alg, 'rsa-pkcs1-sha-256');
  c.importPublicJwk({ ...rs, n: b64u(new Uint8Array([0, ...bytesOf(1024, 0x80)])) }, 'PS256');
  assertCode(() => c.importPublicJwk({ ...rs, n: b64u(bytesOf(1025, 0x01)) }, 'RS256'), 'validation_failed', '8193 bits');
  assertCode(() => c.importPublicJwk({ ...rs, n: b64u(bytesOf(1026, 0x80)) }, 'RS256'), 'validation_failed', '8208 bits');
  assertCode(() => c.importPublicJwk({ ...rs, n: b64u(bytesOf(255, 0x80)) }, 'RS256'), 'validation_failed', '2040 bits');
  assertCode(() => c.importPublicJwk({ ...rs, e: 'AQAAAAE' }, 'RS256'), 'validation_failed', 'exponent 2^32 + 1');
  assertCode(() => c.importPublicJwk({ ...rs, e: b64u(bytesOf(7, 0x01)) }, 'RS256'), 'validation_failed', 'seven-byte exponent');
  assertCode(() => c.importPublicKey({ alg: 'rsa-pkcs1-sha-256', spki: WEAK_KEYS.modulus8800BitsSpki }), 'validation_failed', '8800 bits as SPKI');
});

test('JOSE: every other size an issuer controls is bounded', () => {
  const rs = JOSE.rs.jwk;
  const es = JOSE.es.jwk;
  const ed = JOSE.ed.jwk;
  const long = 'A'.repeat(5_000_000);
  quickly('EC coordinate', () => assertCode(() => c.importPublicJwk({ ...es, x: long }, 'ES256'), 'validation_failed'));
  quickly('Ed25519 point', () => assertCode(() => c.importPublicJwk({ ...ed, x: long }, 'EdDSA'), 'validation_failed'));
  assertCode(() => c.importPublicJwk({ ...es, y: `${es.y}A` }, 'ES256'), 'validation_failed', 'coordinate one character too long');
  assertCode(() => c.importPublicJwk({ ...ed, x: `${ed.x}A` }, 'EdDSA'), 'validation_failed', 'point one character too long');
  assertCode(() => c.importPublicJwk({ ...rs, kid: long }, 'RS256'), 'validation_failed', 'kid');
  const padded: Record<string, unknown> = { ...rs };
  for (let index = 0; index < 30; index += 1) padded[`x-member-${index}`] = index;
  assertCode(() => c.importPublicJwk(padded, 'RS256'), 'validation_failed', 'too many members');
  assertCode(() => c.importPublicJwk({ ...rs, key_ops: Array.from({ length: 17 }, () => 'verify') }, 'RS256'), 'validation_failed', 'too many operations');
  assertCode(() => c.importPublicJwk({ ...rs, key_ops: ['verify', 7] }, 'RS256'), 'validation_failed', 'operation that is not a name');
  assertCode(() => c.importPublicJwk({ ...rs, key_ops: 'verify' }, 'RS256'), 'validation_failed', 'operations not a list');
  // Unknown public members are ignored, as RFC 7517 requires, and never reach the parser.
  c.importPublicJwk({ ...rs, x5c: ['not-a-certificate'], 'x-vendor': { nested: true } }, 'RS256');
});

test('stored values: every binary field and label has a length limit', () => {
  const key = c.importPublicJwk(JOSE.rs.jwk, 'RS256', { kid: 'rfc' });
  const signature = token('RS256', 'rfc', JOSE.rs.signature);
  const long = 'A'.repeat(5_000_000);
  quickly('signature value', () => assertCode(() => c.verify({ ...signature, value: long }, JOSE.rs.input, key), 'validation_failed'));
  // Lengths here are valid base64url lengths, so it is the limit that refuses them and not the spelling.
  assertCode(() => c.verify({ ...signature, value: 'A'.repeat(16_386) }, JOSE.rs.input, key), 'validation_failed', 'just over the field limit');
  assertCode(() => c.verify({ ...signature, value: 'A'.repeat(16_384) }, JOSE.rs.input, key), 'signature_invalid', 'at the field limit');
  assertCode(() => c.verify({ ...signature, alg: 'a'.repeat(65) } as unknown as Signature, JOSE.rs.input, key), 'validation_failed', 'algorithm name');
  assertCode(() => c.importPublicKey({ alg: 'ed25519', spki: long }), 'validation_failed', 'public key');
  const pair = c.generateSigningKeyPair('ed25519');
  assertCode(() => c.importPrivateKey({ ...c.exportPrivateKey(pair.privateKey), pkcs8: long }), 'validation_failed', 'private key');
  assertCode(() => c.verifyDigest({ alg: 'sha-256', value: 'A'.repeat(130) } as Digest, 'x'), 'validation_failed', 'digest');
  assertCode(() => c.parseDigest(`sha-256:${'A'.repeat(130)}`), 'validation_failed', 'digest text');
  const macKey = c.generateSecretKey('hmac-sha-256');
  assertCode(() => c.verifyMac(macKey, { ...c.mac(macKey, 'x'), value: 'A'.repeat(130) } as MacTag, 'x'), 'validation_failed', 'MAC tag');
  const aeadKey = c.generateSecretKey('aes-256-gcm');
  const sealed = c.encrypt(aeadKey, 'x');
  assertCode(() => c.decrypt(aeadKey, { ...sealed, nonce: 'A'.repeat(34) }), 'validation_failed', 'nonce');
  assertCode(() => c.decrypt(aeadKey, { ...sealed, tag: 'A'.repeat(34) }), 'validation_failed', 'tag');
  // Encrypted data is as long as the caller's data: no limit there.
  const large = new Uint8Array(100_000).fill(7);
  assert.equal(c.decrypt(aeadKey, c.encrypt(aeadKey, large)).byteLength, large.byteLength);
});

test('a signature of the wrong length for its algorithm and key is refused before verification', () => {
  const cases = [['RS256', JOSE.rs, 256], ['ES256', JOSE.es, 64], ['EdDSA', JOSE.ed, 64]] as const;
  for (const [name, fixture, length] of cases) {
    const key = c.importPublicJwk(fixture.jwk, name, { kid: 'rfc' });
    assert.equal(Buffer.from(fixture.signature, 'base64url').length, length);
    for (const wrong of [0, 1, length - 1, length + 1, length * 2, 12_000]) {
      const value = b64u(new Uint8Array(wrong).fill(1));
      assertCode(() => c.verify(token(name, 'rfc', value), fixture.input, key), 'signature_invalid', `${name} ${wrong} bytes`);
    }
  }
});

test('RSA keys: the exponent rule holds for keys that arrive as SPKI, not only as JWK', () => {
  const weak = [
    ['exponent 1', WEAK_KEYS.exponentOne],
    ['exponent 3', WEAK_KEYS.exponentThree],
    ['even exponent', WEAK_KEYS.exponentEven],
    ['exponent above 32 bits', WEAK_KEYS.exponentAbove32Bits],
  ] as const;
  for (const [label, fixture] of weak) {
    for (const alg of ['rsa-pkcs1-sha-256', 'rsa-pss-sha-256'] as const) {
      assertCode(() => c.importPublicKey({ alg, spki: fixture.spki }), 'validation_failed', `${label} as SPKI for ${alg}`);
    }
    assertCode(() => c.importPublicJwk(fixture.jwk, 'RS256'), 'validation_failed', `${label} as JWK`);
    assertCode(() => c.importPublicJwk(fixture.jwk, 'PS256'), 'validation_failed', `${label} as JWK`);
  }
  // What the rule prevents: with exponent 1 the padded digest is its own signature. The fixture
  // carries one; it has the right shape and length, and only the refused key would accept it.
  assert.equal(Buffer.from(WEAK_KEYS.exponentOne.forgedSignature, 'base64url').length, 256);
  // A sound key of the same size still imports from both forms.
  const sound = c.importPublicJwk(JOSE.rs.jwk, 'RS256');
  assert.equal(c.importPublicKey(c.exportPublicKey(sound)).kid, sound.kid);
});

const SMALL_ORDER_POINTS = [
  `01${'00'.repeat(31)}`,
  `01${'00'.repeat(30)}80`,
  '00'.repeat(32),
  `${'00'.repeat(31)}80`,
  `ec${'ff'.repeat(30)}7f`,
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
];
const ED25519_SPKI_PREFIX = '302a300506032b6570032100';

test('Ed25519 keys: a point of small order is refused as JWK and as SPKI', () => {
  for (const point of SMALL_ORDER_POINTS) {
    const x = Buffer.from(point, 'hex').toString('base64url');
    assertCode(() => c.importPublicJwk({ kty: 'OKP', crv: 'Ed25519', x }, 'EdDSA'), 'validation_failed', `JWK ${point.slice(0, 8)}`);
    const spki = Buffer.from(ED25519_SPKI_PREFIX + point, 'hex').toString('base64url');
    assertCode(() => c.importPublicKey({ alg: 'ed25519', spki }), 'validation_failed', `SPKI ${point.slice(0, 8)}`);
  }
  // The same wrapping around a real key imports, so the refusals above are about the point.
  const real = Buffer.from(JOSE.ed.jwk.x, 'base64url').toString('hex');
  c.importPublicKey({ alg: 'ed25519', spki: Buffer.from(ED25519_SPKI_PREFIX + real, 'hex').toString('base64url') });
});
