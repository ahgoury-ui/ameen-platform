import { sign as nodeSign, verify as nodeVerify } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { assertAllowed, mismatch, specOf, type SignatureAlgorithm } from './algorithms.js';
import type { Availability } from './availability.js';
import { toBase64Url, toBuffer, type BytesLike } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial, selectKey, type PrivateKey, type PublicKey } from './keys.js';
import { readValue, type Signature } from './values.js';

export type SigningKey = PrivateKey<SignatureAlgorithm>;
export type VerifyKey = PublicKey<SignatureAlgorithm>;

export function sign(availability: Availability, key: SigningKey, message: BytesLike): Signature {
  const material = keyMaterial(key, 'private', 'signature', 'signing');
  availability.ensure(key.alg);
  return { alg: key.alg, kid: key.kid, value: toBase64Url(nodeSign(null, toBuffer(message), material)) };
}

/**
 * Verifies with the algorithm the signature names and the key whose id it names. Returns nothing:
 * every failure throws. `signature_invalid` when no key has that id or the signature is wrong.
 */
export function verify(
  availability: Availability,
  signature: Signature,
  message: BytesLike,
  keys: VerifyKey | readonly VerifyKey[],
  options: VerifyOptions<SignatureAlgorithm> = {},
): void {
  const { alg, kid, bytes } = readValue(signature, 'signature', ['value'], true);
  specOf('signature', alg);
  assertAllowed(alg, options.allow);
  availability.ensure(alg as SignatureAlgorithm);
  verifyWith(keys, alg, kid, bytes.value, toBuffer(message));
}

/** Kernel-internal: the key lookup and the check itself, after the algorithm has been accepted. */
export function verifyWith(keys: VerifyKey | readonly VerifyKey[], alg: string, kid: string, value: Buffer, message: Buffer): void {
  const key = selectKey(keys, kid);
  if (!key) throw invalidSignature('no key with the id the signature names');
  const material = keyMaterial(key, 'public', 'signature', 'verification');
  if (key.alg !== alg) throw mismatch(alg, key.alg);
  let valid = false;
  try {
    valid = nodeVerify(null, message, material, value);
  } catch {
    valid = false;
  }
  if (!valid) throw invalidSignature('signature does not match the message');
}

export function invalidSignature(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.SIGNATURE_INVALID, detail);
}
