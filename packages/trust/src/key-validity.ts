/**
 * The time a key is valid for, and what is held against it. A key that has such a time vouches
 * only for statements whose own time lies inside it; a key without one has no bound, as every key
 * had before keys had a time, so what was signed then goes on verifying. See decision 0118.
 */
import { ErrorCodes, PlatformError, type VerifyKey } from '@ameen/kernel';

export interface KeyValidity {
  /** The first moment the key is valid at, as an ISO time in UTC. */
  readonly notBefore?: string;
  /** The first moment the key is no longer valid at. */
  readonly notAfter?: string;
}

interface Span {
  readonly from: number;
  readonly until: number;
}

/** The first line of what is signed where a signature names the time it was made at. */
const SIGNED_AT = 'ameen.signed-at-v1';
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const spans = new WeakMap<VerifyKey, Span>();

/** The moment a text names, in milliseconds; undefined when it is not a time as the platform writes one. */
export function momentOf(text: unknown): number | undefined {
  if (typeof text !== 'string' || !TIME.test(text)) return undefined;
  const moment = Date.parse(text);
  return Number.isNaN(moment) ? undefined : moment;
}

/**
 * What is signed where the signature names its own time: the time is bound to the message, so
 * that nobody can give a signature another time than the one its signer wrote.
 */
export function timedMessage(signedAt: string, message: string): string {
  return `${SIGNED_AT}\n${signedAt}\n${message}`;
}

/** Reads the validity of a key record. A time that cannot be read is refused: it would otherwise count as no bound. */
export function spanOf(record: KeyValidity): Span | undefined {
  const { notBefore, notAfter } = record ?? {};
  if (notBefore === undefined && notAfter === undefined) return undefined;
  const from = notBefore === undefined ? Number.NEGATIVE_INFINITY : momentOf(notBefore);
  const until = notAfter === undefined ? Number.POSITIVE_INFINITY : momentOf(notAfter);
  if (from === undefined || until === undefined || from >= until) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the validity of a key is two times in UTC, such as 2027-01-05T00:00:00Z, the first before the second');
  }
  return { from, until };
}

export function keepSpan(key: VerifyKey, record: KeyValidity): void {
  const span = spanOf(record);
  if (span) spans.set(key, span);
}

export const spanOfKey = (key: VerifyKey): Span | undefined => spans.get(key);

/** Whether a key record is valid at a moment. */
export function validAt(record: KeyValidity, moment: number): boolean {
  const span = spanOf(record);
  return !span || (span.from <= moment && moment < span.until);
}

/**
 * Throws unless every key was valid at the time the signed statement names. `at` is that time as
 * the statement gives it; a statement whose time cannot be read is not valid under a key that has a
 * time, because it could then claim any.
 */
export function assertValidAt(used: readonly VerifyKey[], at: unknown): void {
  const bounded = used.map((key) => ({ key, span: spans.get(key) })).filter((one): one is { key: VerifyKey; span: Span } => one.span !== undefined);
  if (bounded.length === 0) return;
  const moment = momentOf(at);
  if (moment === undefined) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `the key ${bounded[0]?.key.kid} is valid for a time, and neither its signature nor what it signed names a time it can be held against`);
  for (const { key, span } of bounded) {
    if (moment < span.from) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `the ${key.alg} key ${key.kid} was not yet valid at ${String(at)}, the time its signature is held against`);
    if (moment >= span.until) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `the ${key.alg} key ${key.kid} was no longer valid at ${String(at)}, the time its signature is held against`);
  }
}

/** The earliest end of the validity of these keys; infinite when none has one. */
export function validUntil(used: readonly VerifyKey[]): number {
  return Math.min(Number.POSITIVE_INFINITY, ...used.map((key) => spans.get(key)?.until ?? Number.POSITIVE_INFINITY));
}
