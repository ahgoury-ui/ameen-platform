import assert from 'node:assert/strict';
import { PlatformError, type ErrorCode } from '../src/index.js';

export const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
export const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
export const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));
export const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const fromB64u = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64url'));

/** Asserts that `run` throws a PlatformError with exactly this code. */
export function assertCode(run: () => unknown, code: ErrorCode, label = ''): void {
  assert.throws(
    run,
    (error) => {
      assert.ok(error instanceof PlatformError, `${label} expected a PlatformError, got ${String(error)}`);
      assert.equal(error.code, code, label);
      return true;
    },
    label,
  );
}

/** Returns the value with one bit of one base64url field flipped. */
export function flip<T extends object>(value: T, field: keyof T & string): T {
  const bytes = fromB64u(String(value[field]));
  const index = Math.floor(bytes.length / 2);
  bytes[index] = (bytes[index] ?? 0) ^ 0x01;
  return { ...value, [field]: b64u(bytes) };
}
