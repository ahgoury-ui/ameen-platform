/**
 * The private half of an ML-DSA-65 key has more than one form as PKCS#8: the seed alone (54 bytes),
 * or the seed with the key worked out from it (4098 bytes). Which one a runtime writes depends on
 * its version. A signing key is made on one machine and used on another, so each form has to be
 * read wherever the algorithm is there, and sign what the same public key verifies.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '../src/index.js';
import { ITS_PUBLIC_SPKI, LONG_FORM_PKCS8 } from './ml-dsa-vector.js';

const ALG = 'ml-dsa-65';
const bytesOf = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'base64url'));
const textOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

/** The seed of a private key in the long form: the first of the two strings of bytes it holds. */
function seedOf(long: Uint8Array): Uint8Array {
  // SEQUENCE { version, algorithm, OCTET STRING { SEQUENCE { OCTET STRING seed (32), OCTET STRING key (4032) } } }
  assert.equal(long.length, 4098);
  assert.deepEqual([...long.subarray(28, 30)], [0x04, 0x20], 'the seed stands where the long form has it');
  return long.subarray(30, 62);
}

/** The same key with the seed alone, as RFC 9881 writes it: the seed under the tag [0]. */
function shortForm(seed: Uint8Array): Uint8Array {
  const algorithm = [0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12];
  const body = [0x02, 0x01, 0x00, ...algorithm, 0x04, 0x22, 0x80, 0x20, ...seed];
  return Uint8Array.from([0x30, body.length, ...body]);
}

function signsFor(pkcs8: string, spki: string, label: string): void {
  const key = cryptoRegistry.importPrivateKey({ alg: ALG, kid: 'test-vector', pkcs8 });
  const signature = cryptoRegistry.sign(key, 'a statement');
  cryptoRegistry.verify(signature, 'a statement', [cryptoRegistry.importPublicKey({ alg: ALG, kid: 'test-vector', spki })], { allow: [ALG] });
  assert.throws(() => cryptoRegistry.verify(signature, 'another statement', [cryptoRegistry.importPublicKey({ alg: ALG, kid: 'test-vector', spki })], { allow: [ALG] }), label);
}

test('a private ML-DSA-65 key in the long form and the same key as its seed alone are both read here, and both sign what its public key verifies', (t) => {
  if (!cryptoRegistry.isAvailable(ALG)) return t.skip('SKIP: this runtime has no ML-DSA-65');
  signsFor(LONG_FORM_PKCS8, ITS_PUBLIC_SPKI, 'the long form');
  const short = shortForm(seedOf(bytesOf(LONG_FORM_PKCS8)));
  assert.equal(short.length, 54);
  signsFor(textOf(short), ITS_PUBLIC_SPKI, 'the seed alone');
});

test('whichever form this runtime writes is read by it, and where that is the long form, the seed alone of the same key is read too', (t) => {
  if (!cryptoRegistry.isAvailable(ALG)) return t.skip('SKIP: this runtime has no ML-DSA-65');
  const pair = cryptoRegistry.generateSigningKeyPair(ALG, { kid: 'test-vector' });
  const written = cryptoRegistry.exportPrivateKey(pair.privateKey);
  const spki = cryptoRegistry.exportPublicKey(pair.publicKey).spki;
  const bytes = bytesOf(written.pkcs8);
  t.diagnostic(`this runtime writes a private ML-DSA-65 key of ${bytes.length} bytes`);
  signsFor(written.pkcs8, spki, 'as written');
  // From the long form the seed can be taken; the long form cannot be made from the seed without the algorithm itself.
  if (bytes.length === 4098) signsFor(textOf(shortForm(seedOf(bytes))), spki, 'the seed alone');
});
