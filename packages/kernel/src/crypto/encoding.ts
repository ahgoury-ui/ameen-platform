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

/** Strict: unpadded base64url in its one canonical spelling, so equal bytes always have equal text. */
export function fromBase64Url(text: unknown, label: string): Buffer {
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
