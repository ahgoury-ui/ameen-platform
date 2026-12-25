/** Errors, time and small helpers shared by the parts of the action gateway. */
import { ErrorCodes, PlatformError, canonicalJson, isPlatformError, type ActorRef, type CryptoRegistry, type Digest, type ErrorCode, type JsonObject, type PublicError } from '@ameen/kernel';

/** Resolves after the given time, or at once when the signal fires. Injected, so that tests use no real time. */
export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A timer of the runtime that does not keep the process alive and is cleared when it is no longer needed. */
export const runtimeWait: Wait = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    timer.unref();
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export const GATEWAY: ActorRef = Object.freeze({ kind: 'system', id: 'action-gateway' });
export const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * A failure with a reason that is one of this package's own words. Nothing a business system, a
 * secret store or the network said is ever put into an error: such a text can repeat a customer's
 * data or a credential.
 */
export function fail(code: ErrorCode, reason: string, details: JsonObject = {}): PlatformError {
  return new PlatformError(code, `action gateway: ${reason}`, { details: { ...details, reason } });
}

/**
 * A call that was carried out, with an answer that cannot be used: too large, or not what it should
 * be. For a write this is not a failure, and saying so would invite doing it again.
 */
export const completed = (reason: string, details: JsonObject = {}): PlatformError => fail(ErrorCodes.UNAVAILABLE, reason, { ...details, completed: true });

export const isCompleted = (error: unknown): boolean => isPlatformError(error) && error.details?.['completed'] === true;

export const invalid = (reason: string): PlatformError => fail(ErrorCodes.VALIDATION_FAILED, reason);

export function reasonOf(error: unknown): string {
  const reason = isPlatformError(error) ? error.details?.['reason'] : undefined;
  return typeof reason === 'string' ? reason : isPlatformError(error) ? error.code : 'internal';
}

/** The code of a failure when it is one of `allowed`, `internal` otherwise: what a receipt and a caller are told. */
export function codeOf(error: unknown, allowed: readonly ErrorCode[]): ErrorCode {
  return isPlatformError(error) && allowed.includes(error.code) ? error.code : ErrorCodes.INTERNAL;
}

/** The governed wording of a code. Never the text of the failure itself. */
export function publicError(code: ErrorCode, retryable?: boolean): PublicError {
  const error = new PlatformError(code).toPublic();
  return retryable === undefined ? error : { ...error, retryable: error.retryable && retryable };
}

/** An object literal: its prototype is `Object.prototype` or `null`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** An own property of an object literal; `undefined` for anything inherited. */
export function own(value: unknown, key: string): unknown {
  return isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

export const isText = (value: unknown, max: number, min = 1): value is string => typeof value === 'string' && value.length >= min && value.length <= max && value.isWellFormed();

/** SHA-256 of the canonical JSON of a value. */
export function digestOf(crypto: CryptoRegistry, value: unknown): Digest {
  return crypto.hash('sha-256', canonicalJson(value));
}

/** A storage key made of a digest, so that no text chosen outside (an action id, a caller's key, a token) is ever a key. */
export function keyOf(crypto: CryptoRegistry, ...parts: readonly string[]): string {
  return digestOf(crypto, parts).value;
}

export function sameDigest(crypto: CryptoRegistry, left: Digest | undefined, right: Digest | undefined): boolean {
  if (!left || !right || typeof left.value !== 'string' || typeof right.value !== 'string') return false;
  return left.alg === right.alg && crypto.constantTimeEqual(left.value, right.value);
}

/** The JSON text of a value in UTF-8 bytes, or `undefined` when it is not JSON. */
export function jsonBytes(value: unknown): number | undefined {
  try {
    return Buffer.byteLength(canonicalJson(value));
  } catch {
    return undefined;
  }
}

/** A deep copy that shares nothing with what was passed in, frozen. Only for values known to be JSON. */
export function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (item: unknown): void => {
    if (typeof item !== 'object' || item === null || Object.isFrozen(item)) return;
    Object.values(item).forEach(freeze);
    Object.freeze(item);
  };
  freeze(copy);
  return copy;
}
