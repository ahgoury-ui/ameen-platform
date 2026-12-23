import { ErrorCodes, PlatformError } from '../errors.js';

/** Bytes, or text that is taken as UTF-8. */
export type BytesLike = Uint8Array | string;

export function toBuffer(data: BytesLike): Buffer {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'expected bytes or text');
}

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

/** The longest text of any binary field except encrypted data: room for every registered key and signature. */
export const MAX_FIELD_CHARS = 16_384;

/**
 * Strict: unpadded base64url in its one canonical spelling, so equal bytes always have equal text.
 * The length limit is checked before anything looks at the content, so the cost of refusing an
 * oversized input does not grow with its size. Every caller states its limit.
 */
export function fromBase64Url(text: unknown, label: string, maxChars: number): Buffer {
  if (typeof text === 'string' && text.length > maxChars) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} is longer than ${maxChars} characters`);
  }
  if (typeof text === 'string' && BASE64URL_PATTERN.test(text)) {
    const bytes = Buffer.from(text, 'base64url');
    if (bytes.toString('base64url') === text) return bytes;
  }
  throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} must be unpadded base64url`);
}

/** Joins parts so that no two different lists of parts give the same bytes: each is prefixed with its length. */
export function lengthPrefixed(parts: readonly Uint8Array[]): Buffer {
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.byteLength);
    chunks.push(length, part);
  }
  return Buffer.concat(chunks);
}

/** A copy that shares no memory with the runtime's buffer pool. */
export function toBytes(buffer: Uint8Array): Uint8Array {
  return new Uint8Array(buffer);
}
