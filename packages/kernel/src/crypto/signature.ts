import { ErrorCodes, PlatformError } from '../errors.js';
import { ALGORITHMS, RESERVED_MESSAGE_PREFIX, VERIFIABLE, assertAllowed, specOf, type SignatureAlgorithm, type VerificationAlgorithm } from './algorithms.js';
import { rawSign, rawVerify } from './asymmetric.js';
import type { Availability } from './availability.js';
import { toBase64Url, toBuffer, type BytesLike } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial, selectKey, type PrivateKey, type PublicKey } from './keys.js';
import { readValue, type Signature } from './values.js';

export type SigningKey = PrivateKey<SignatureAlgorithm>;
export type VerifyKey = PublicKey<VerificationAlgorithm>;

const RESERVED = Buffer.from(RESERVED_MESSAGE_PREFIX, 'utf8');

/** Plain signatures never cover a message in the registry's reserved space, so they cannot stand in for a composite part. */
function plainMessage(message: BytesLike): Buffer {
  const bytes = toBuffer(message);
  if (bytes.subarray(0, RESERVED.length).equals(RESERVED)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `a message starting with "${RESERVED_MESSAGE_PREFIX}" can only be signed or verified as a composite`);
  }
  return bytes;
}

export function sign<A extends SignatureAlgorithm>(availability: Availability, key: PrivateKey<A>, message: BytesLike): Signature<A> {
  const material = keyMaterial(key, 'private', 'signature', 'signing');
  availability.ensure(key.alg);
  return { alg: key.alg, kid: key.kid, value: toBase64Url(rawSign(ALGORITHMS[key.alg], material, plainMessage(message))) };
}

/**
 * Verifies with the algorithm the signature names and the key that has its id and algorithm.
 * Returns nothing: every failure throws. `signature_invalid` when no key has that id or the
 * signature is wrong.
 */
export function verify(
  availability: Availability,
  signature: Signature,
  message: BytesLike,
  keys: VerifyKey | readonly VerifyKey[],
  options: VerifyOptions<VerificationAlgorithm> = {},
): void {
  const { alg, kid, bytes } = readValue(signature, 'signature', ['value'], 'any');
  specOf(VERIFIABLE, alg);
  assertAllowed(alg, options.allow);
  availability.ensure(alg as VerificationAlgorithm);
  verifyWith(keys, alg as VerificationAlgorithm, kid, bytes.value, plainMessage(message));
}

/** Kernel-internal: the key lookup and the check itself, after the algorithm has been accepted. */
export function verifyWith(keys: VerifyKey | readonly VerifyKey[], alg: VerificationAlgorithm, kid: string, value: Buffer, message: Buffer): void {
  const key = selectKey(keys, kid, alg);
  if (!key) throw invalidSignature('no key with the id the signature names');
  const material = keyMaterial(key, 'public', VERIFIABLE, 'verification');
  if (!rawVerify(ALGORITHMS[alg], material, message, value)) throw invalidSignature('signature does not match the message');
}

export function invalidSignature(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.SIGNATURE_INVALID, detail);
}
