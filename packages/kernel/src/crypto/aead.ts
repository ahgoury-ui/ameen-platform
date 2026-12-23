import { createCipheriv, createDecipheriv, randomBytes, type CipherGCMOptions, type CipherGCMTypes } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { assertAllowed, specOf, type AeadAlgorithm } from './algorithms.js';
import type { Availability } from './availability.js';
import { lengthPrefixed, toBase64Url, toBuffer, toBytes, type BytesLike } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial, selectKey, type SecretKey } from './keys.js';
import { readValue, type Ciphertext } from './values.js';

export type AeadKey = SecretKey<AeadAlgorithm>;

export interface AeadOptions {
  /** Associated data: authenticated, not encrypted. Decryption needs exactly the same bytes. */
  readonly aad?: BytesLike;
}

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const OPTIONS = { authTagLength: TAG_BYTES } as CipherGCMOptions;
const HEADER = Buffer.from('ameen.aead.v1', 'utf8');

/**
 * What is authenticated beside the ciphertext: the format, the algorithm, the key id and the
 * caller's data. Changing any of them, including the labels of a stored value, fails decryption.
 */
function boundData(alg: string, kid: string, aad: BytesLike | undefined): Buffer {
  return lengthPrefixed([HEADER, Buffer.from(alg, 'utf8'), Buffer.from(kid, 'utf8'), toBuffer(aad ?? new Uint8Array(0))]);
}

/**
 * Encrypts under a nonce generated here, fresh for every call. Nonces are random 96-bit values, so
 * one key should encrypt well under 2^32 messages: use a key per tenant and purpose, and rotate.
 */
export function encrypt(availability: Availability, key: AeadKey, plaintext: BytesLike, options: AeadOptions = {}): Ciphertext {
  const material = keyMaterial(key, 'secret', 'aead', 'encryption');
  availability.ensure(key.alg);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(specOf('aead', key.alg).node as CipherGCMTypes, material, nonce, OPTIONS);
  cipher.setAAD(boundData(key.alg, key.kid, options.aad));
  const ciphertext = Buffer.concat([cipher.update(toBuffer(plaintext)), cipher.final()]);
  return {
    alg: key.alg,
    kid: key.kid,
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(ciphertext),
    tag: toBase64Url(cipher.getAuthTag()),
  };
}

/** Decrypts with the key the value names. `integrity_failed` when anything was changed or the key is not the one. */
export function decrypt(
  availability: Availability,
  keys: AeadKey | readonly AeadKey[],
  sealed: Ciphertext,
  options: AeadOptions & VerifyOptions<AeadAlgorithm> = {},
): Uint8Array {
  // The encrypted data is as long as what the caller chose to encrypt; the cost of reading it is linear.
  const { alg, kid, bytes } = readValue(sealed, 'ciphertext', ['nonce', 'ciphertext', 'tag'], 'own', { nonce: 32, tag: 32, ciphertext: Infinity });
  const spec = specOf('aead', alg);
  assertAllowed(alg, options.allow);
  availability.ensure(alg as AeadAlgorithm);
  const key = selectKey(keys, kid, alg);
  if (!key) throw failed('no key with the id the ciphertext names');
  const material = keyMaterial(key, 'secret', 'aead', 'decryption');
  if (bytes.nonce.length !== NONCE_BYTES || bytes.tag.length !== TAG_BYTES) throw failed('nonce or tag has the wrong length');
  try {
    const decipher = createDecipheriv(spec.node as CipherGCMTypes, material, bytes.nonce, OPTIONS);
    decipher.setAAD(boundData(alg, kid, options.aad));
    decipher.setAuthTag(bytes.tag);
    return toBytes(Buffer.concat([decipher.update(bytes.ciphertext), decipher.final()]));
  } catch {
    throw failed('ciphertext failed authentication');
  }
}

function failed(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, detail);
}
