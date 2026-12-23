import { ErrorCodes, PlatformError } from '../errors.js';
import { assertAllowed, specOf, type KdfAlgorithm, type KemAlgorithm } from './algorithms.js';
import { kemFunctions } from './asymmetric.js';
import type { Availability } from './availability.js';
import { toBase64Url } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial, makeSecretKey, selectKey, type PrivateKey, type PublicKey, type SecretKey } from './keys.js';
import { assertKeyId, readValue, type Encapsulation } from './values.js';

export type EncapsulationKey = PublicKey<KemAlgorithm>;
export type DecapsulationKey = PrivateKey<KemAlgorithm>;

/** The shared secret is input for a KDF and nothing else: derive the working key from it. */
export type SharedSecret = SecretKey<KdfAlgorithm>;

const SHARED_SECRET_ALGORITHM: KdfAlgorithm = 'hkdf-sha-256';

export interface Encapsulated {
  /** Send or store this. */
  readonly encapsulation: Encapsulation;
  /** Keep this in memory only. */
  readonly sharedSecret: SharedSecret;
}

/** Makes a fresh shared secret for the holder of the private key. */
export function encapsulate(availability: Availability, key: EncapsulationKey): Encapsulated {
  const material = keyMaterial(key, 'public', 'kem', 'encapsulation');
  // The id is written into the encapsulation and names the private key that opens it: one of the platform's own.
  assertKeyId(key.kid);
  availability.ensure(key.alg);
  const { sharedKey, ciphertext } = kemFunctions().encapsulate(material);
  return {
    encapsulation: { alg: key.alg, kid: key.kid, ciphertext: toBase64Url(ciphertext) },
    sharedSecret: makeSecretKey(SHARED_SECRET_ALGORITHM, key.kid, sharedKey),
  };
}

/**
 * Recovers the shared secret. `integrity_failed` when no key has the id or the ciphertext is
 * malformed. A well-formed but altered ciphertext does not fail here: by design of the algorithm it
 * yields an unrelated secret, and whatever was protected with the real one then fails to decrypt.
 */
export function decapsulate(
  availability: Availability,
  keys: DecapsulationKey | readonly DecapsulationKey[],
  encapsulation: Encapsulation,
  options: VerifyOptions<KemAlgorithm> = {},
): SharedSecret {
  const { alg, kid, bytes } = readValue(encapsulation, 'encapsulation', ['ciphertext'], 'own');
  specOf('kem', alg);
  assertAllowed(alg, options.allow);
  availability.ensure(alg as KemAlgorithm);
  const key = selectKey(keys, kid, alg);
  if (!key) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'no key with the id the encapsulation names');
  const material = keyMaterial(key, 'private', 'kem', 'decapsulation');
  let shared: Uint8Array;
  try {
    shared = kemFunctions().decapsulate(material, bytes.ciphertext);
  } catch {
    throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'encapsulation could not be opened');
  }
  return makeSecretKey(SHARED_SECRET_ALGORITHM, kid, shared);
}
