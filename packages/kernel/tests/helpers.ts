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

function atLeast(version: string, major: number, minor: number): boolean {
  const [first = 0, second = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
  return first > major || (first === major && second >= minor);
}

/**
 * Whether this runtime must have ML-DSA and ML-KEM, decided without asking the code under test:
 * OpenSSL 3.5 brought the algorithms and Node 24.7 exposed them. Where this is true, a registry
 * that reports them missing is a defect, and the tests fail instead of taking the degraded branch.
 */
export const RUNTIME_HAS_POST_QUANTUM = atLeast(process.versions.openssl, 3, 5) && atLeast(process.versions.node, 24, 7);

/** Asserts that the registry agrees with the runtime about a post-quantum algorithm, and returns the runtime's answer. */
export function postQuantumExpected(registry: { isAvailable(alg: string): boolean }, alg: 'ml-dsa-65' | 'ml-kem-768'): boolean {
  assert.equal(registry.isAvailable(alg), RUNTIME_HAS_POST_QUANTUM, `${alg}: the registry and the runtime disagree about availability`);
  return RUNTIME_HAS_POST_QUANTUM;
}
