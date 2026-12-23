import { randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { toBase64Url, toBuffer, toBytes, type BytesLike } from './encoding.js';

const MAX_RANDOM_BYTES = 65_536;

/** Bytes from the runtime's cryptographic generator. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 1 || length > MAX_RANDOM_BYTES) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `random length must be a whole number from 1 to ${MAX_RANDOM_BYTES}`);
  }
  return toBytes(nodeRandomBytes(length));
}

/** An unguessable token in base64url: 32 bytes (43 characters) unless told otherwise. */
export function randomToken(bytes = 32): string {
  return toBase64Url(randomBytes(bytes));
}

/**
 * Compares without revealing where two values differ. Values of different length are unequal, and
 * that much (the length) is not hidden: compare digests or MACs when the length itself is secret.
 */
export function constantTimeEqual(left: BytesLike, right: BytesLike): boolean {
  const a = toBuffer(left);
  const b = toBuffer(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
