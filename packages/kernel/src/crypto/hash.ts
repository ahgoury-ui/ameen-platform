import { createHash } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { assertAllowed, specOf, type HashAlgorithm } from './algorithms.js';
import type { Availability } from './availability.js';
import { fromBase64Url, toBase64Url, toBuffer, type BytesLike } from './encoding.js';
import { constantTimeEqual } from './random.js';
import { readValue, type Digest } from './values.js';

/** A digest or MAC tag is at most 64 bytes, 86 characters. */
export const MAX_DIGEST_CHARS = 128;

export interface VerifyOptions<A extends string> {
  /** Accept only these algorithms, even where others are registered. Refuses a downgrade. */
  readonly allow?: readonly A[];
}

export function hash(availability: Availability, alg: HashAlgorithm, data: BytesLike): Digest {
  const spec = specOf('hash', alg);
  availability.ensure(alg);
  return { alg, value: toBase64Url(createHash(spec.node).update(toBuffer(data)).digest()) };
}

/** Recomputes the digest with the algorithm the value names. `integrity_failed` when it differs. */
export function verifyDigest(availability: Availability, digest: Digest, data: BytesLike, options: VerifyOptions<HashAlgorithm> = {}): void {
  const { alg, bytes } = readValue(digest, 'digest', ['value'], 'none', MAX_DIGEST_CHARS);
  specOf('hash', alg);
  assertAllowed(alg, options.allow);
  const expected = fromBase64Url(hash(availability, alg as HashAlgorithm, data).value, 'digest', MAX_DIGEST_CHARS);
  if (!constantTimeEqual(expected, bytes.value)) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'digest does not match the data');
}

/** The one-line form `alg:value`, for places that hold a digest as text. */
export function formatDigest(digest: Digest): string {
  const { alg, bytes } = readValue(digest, 'digest', ['value'], 'none', MAX_DIGEST_CHARS);
  specOf('hash', alg);
  return `${alg}:${toBase64Url(bytes.value)}`;
}

export function parseDigest(text: string): Digest {
  const separator = typeof text === 'string' ? text.indexOf(':') : -1;
  if (separator <= 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'digest text must be alg:value');
  const alg = text.slice(0, separator);
  const spec = specOf('hash', alg);
  const value = text.slice(separator + 1);
  if (fromBase64Url(value, 'digest value', MAX_DIGEST_CHARS).length !== spec.outputBytes) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `digest value has the wrong length for ${alg}`);
  }
  return { alg: alg as HashAlgorithm, value };
}
