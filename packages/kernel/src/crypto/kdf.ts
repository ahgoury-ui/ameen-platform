import { hkdfSync } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { mismatch, specOf, type KdfAlgorithm, type SecretKeyAlgorithm } from './algorithms.js';
import type { Availability } from './availability.js';
import { lengthPrefixed, toBuffer, toBytes, type BytesLike } from './encoding.js';
import { ALGORITHMS } from './algorithms.js';
import { keyMaterial, makeSecretKey, type KeyOptions, type SecretKey } from './keys.js';

export interface DeriveInput {
  readonly alg: KdfAlgorithm;
  /** A key made for this KDF (such as a KEM shared secret), or raw input key material. */
  readonly ikm: SecretKey<KdfAlgorithm> | Uint8Array;
  readonly salt?: BytesLike;
  /** What the output is for. Different purposes must use different info. */
  readonly info?: BytesLike;
}

/**
 * HKDF (RFC 5869), exactly as specified: for interoperating with something that fixes the inputs.
 * Returns `length` bytes. To make a key for use inside the platform, call `deriveKey`.
 */
export function deriveBytes(availability: Availability, input: DeriveInput & { readonly length: number }): Uint8Array {
  const spec = specOf('kdf', input.alg);
  availability.ensure(input.alg);
  const hashBytes = spec.outputBytes ?? 32;
  if (!Number.isInteger(input.length) || input.length < 1 || input.length > 255 * hashBytes) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `derived length must be a whole number from 1 to ${255 * hashBytes}`);
  }
  const ikm = inputKeyMaterial(input);
  const salt = toBuffer(input.salt ?? new Uint8Array(0));
  const info = toBuffer(input.info ?? new Uint8Array(0));
  return toBytes(new Uint8Array(hkdfSync(spec.node, ikm, salt, info, input.length)));
}

function inputKeyMaterial(input: DeriveInput): Uint8Array {
  if (input.ikm instanceof Uint8Array) {
    if (input.ikm.byteLength === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'input key material is empty');
    return input.ikm;
  }
  const material = keyMaterial(input.ikm, 'secret', 'kdf', 'key derivation');
  if (input.ikm.alg !== input.alg) throw mismatch(input.alg, input.ikm.alg);
  return material.export();
}

const KEY_LABEL = Buffer.from('ameen.kdf.v1', 'utf8');

/**
 * Derives a key for `derive.alg`, of the length that algorithm generates. `info` names the purpose
 * and is required. The target algorithm is mixed into the derivation with it, so the same input
 * never yields the same bytes for two algorithms or two purposes.
 */
export function deriveKey<A extends SecretKeyAlgorithm>(
  availability: Availability,
  input: DeriveInput & { readonly derive: KeyOptions & { readonly alg: A } },
): SecretKey<A> {
  const target = ALGORITHMS[input.derive.alg]?.key;
  if (!target) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'unknown secret-key algorithm for the derived key');
  availability.ensure(input.derive.alg);
  const purpose = input.info === undefined ? Buffer.alloc(0) : toBuffer(input.info);
  if (purpose.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a derived key needs a purpose in info');
  const info = lengthPrefixed([KEY_LABEL, Buffer.from(input.derive.alg, 'utf8'), purpose]);
  return makeSecretKey(input.derive.alg, input.derive.kid, deriveBytes(availability, { ...input, info, length: target.generate }));
}
