import { ErrorCodes, PlatformError, canonicalJson, type JsonPrimitive, type JsonValue, type PageOptions } from '@ameen/kernel';
import { encodeText, prefixEnd } from './text.js';

/** Sizes in bytes after encoding. The key limits keep every index row within what PostgreSQL accepts. */
export const NAME_BYTES = 256;
export const KEY_BYTES = 1024;
export const MAX_PAGE = 1000;
const DEFAULT_PAGE = 100;
/** Ten years: longer than any lease or lifetime, and far from the range of a date. */
export const MAX_DURATION_MS = 315_360_000_000;

export interface StoreLimits {
  /** Largest JSON value (key-value entry, document, event, job payload), as UTF-8. */
  readonly maxJsonBytes: number;
  readonly maxBlobBytes: number;
}

export const DEFAULT_LIMITS: StoreLimits = Object.freeze({ maxJsonBytes: 4 * 1024 * 1024, maxBlobBytes: 16 * 1024 * 1024 });

export function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

export function conflict(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.CONFLICT, detail);
}

export function closed(): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, 'the store is closed');
}

/** `ifVersion` against the version in force: 0 when there is no row. */
export function checkVersion(current: number, ifVersion: number | undefined): void {
  if (ifVersion !== undefined && ifVersion !== current) throw conflict('the version is not the expected one');
}

function text(value: string, label: string, limit: number): string {
  if (typeof value !== 'string' || value === '') throw invalid(`${label} must be a non-empty text`);
  if (!value.isWellFormed()) throw invalid(`${label} is not well-formed Unicode`);
  const encoded = encodeText(value);
  if (Buffer.byteLength(encoded) > limit) throw invalid(`${label} is longer than ${limit} bytes`);
  return encoded;
}

/** A namespace, collection, stream, queue or similar. Returns the encoded form. */
export function checkName(value: string, label: string): string {
  return text(value, label, NAME_BYTES);
}

/** A key or id inside a namespace. Returns the encoded form. */
export function checkKey(value: string, label: string): string {
  return text(value, label, KEY_BYTES);
}

export function checkInteger(value: number, label: string, min: number, max: number = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`${label} must be a whole number from ${min} to ${max}`);
  return value;
}

export function checkOptionalInteger(value: number | undefined, label: string, min: number, max?: number): number | undefined {
  return value === undefined ? undefined : checkInteger(value, label, min, max);
}

/** The canonical text of a JSON value. What JSON cannot carry is refused, never changed silently. */
export function checkJson(value: JsonValue, label: string, limits: StoreLimits): string {
  const json = canonicalJson(value);
  if (Buffer.byteLength(json) > limits.maxJsonBytes) throw invalid(`${label} is larger than ${limits.maxJsonBytes} bytes`);
  return json;
}

export function checkObject(value: JsonValue, label: string, limits: StoreLimits): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(`${label} must be a JSON object`);
  return checkJson(value, label, limits);
}

export function checkPrimitives(record: Readonly<Record<string, JsonPrimitive>>, label: string): void {
  for (const value of Object.values(record)) {
    const fits = value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
    if (!fits) throw invalid(`${label} may hold only text, finite numbers, booleans and null`);
  }
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** An instant with its offset. Without one, a time means something else on every node. */
export function checkTime(value: string, label: string): number {
  const parts = typeof value === 'string' ? INSTANT.exec(value)?.slice(1).map((part) => Number(part ?? 0)) : undefined;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offsetHour = 0, offsetMinute = 0] = parts ?? [];
  // Date.parse turns 30 February into March; the calendar here does not.
  const exists = month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(2000 + (year % 400), month, 0)).getUTCDate() && hour < 24 && minute < 60 && second < 60;
  const time = parts && exists && offsetHour < 24 && offsetMinute < 60 ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw invalid(`${label} must be an RFC 3339 timestamp with Z or an offset such as +02:00`);
  return time;
}

export const iso = (time: number): string => new Date(time).toISOString();

export function encodeCursor(kind: string, parts: readonly string[]): string {
  return Buffer.from(JSON.stringify([kind, ...parts])).toString('base64url');
}

export function decodeCursor(kind: string, cursor: string, count: number): string[] {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid('cursor is not valid');
  }
  const fits = Array.isArray(parts) && parts.length === count + 1 && parts.every((part) => typeof part === 'string' && !part.includes('\0'));
  if (!fits || (parts as string[])[0] !== kind) throw invalid('cursor does not belong to this query');
  return (parts as string[]).slice(1);
}

/** The keys to list, in code point order: `from <= key < until`, `key > after`. */
export interface KeyRange {
  readonly from: string;
  readonly until: string | undefined;
  readonly after: string | undefined;
  /** One more than the page size, to learn whether another page follows. */
  readonly fetch: number;
}

export function pageLimit(options: PageOptions): number {
  return checkInteger(options.limit ?? DEFAULT_PAGE, 'limit', 1, MAX_PAGE);
}

export function keyRange(kind: string, options: PageOptions & { readonly prefix?: string }): KeyRange {
  const prefix = options.prefix ? checkKey(options.prefix, 'prefix') : '';
  const after = options.cursor === undefined ? undefined : decodeCursor(kind, options.cursor, 1)[0];
  return { from: prefix, until: prefixEnd(prefix), after, fetch: pageLimit(options) + 1 };
}

/** Cuts rows fetched with one extra into a page and the cursor of its last row. */
export function toPage<R, T>(rows: readonly R[], limit: number, cursorOf: (row: R) => string, map: (row: R) => T): { items: T[]; cursor?: string } {
  const kept = rows.slice(0, limit);
  const last = kept.at(-1);
  const items = kept.map(map);
  return rows.length > limit && last !== undefined ? { items, cursor: cursorOf(last) } : { items };
}
