/**
 * What a request to the admin API may carry. Each route says which fields it takes; anything else
 * is refused, and so are names that reach into prototypes, values nested too deeply and texts that
 * are too long. What a field means is checked by the module the route calls.
 */
import { ErrorCodes, PlatformError, type JsonObject } from '@ameen/kernel';

export type FieldKind = 'text' | 'text?' | 'reason' | 'integer' | 'integer?' | 'flag' | 'flag?' | 'json' | 'json?' | 'texts?' | 'document?' | 'bytes?';
export type Shape = Readonly<Record<string, FieldKind>>;

/** For routes that give a list a page at a time. */
export const PAGE: Shape = Object.freeze({ limit: 'integer?', cursor: 'text?' });
export const NONE: Shape = Object.freeze({});

export const MAX_DEPTH = 32;
const MAX_TEXT = 4096;
/** A description of somebody's system, pasted as it is. */
const MAX_DOCUMENT = 2_000_000;
/** A file that is no text, in Base64: 4 MiB. */
export const MAX_BYTES = 4 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_BYTES / 3);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const invalid = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `control plane: ${detail}`);

/** Refuses a parsed JSON value that nests deeper than allowed or names a member that is none of a plain object's own business. */
export function assertPlain(value: unknown, maxDepth = MAX_DEPTH): void {
  const rest: [unknown, number][] = [[value, 0]];
  for (let next = rest.pop(); next; next = rest.pop()) {
    const [item, depth] = next;
    if (typeof item !== 'object' || item === null) continue;
    if (depth >= maxDepth) throw invalid('the content is nested too deeply');
    for (const [key, below] of Object.entries(item)) {
      if (FORBIDDEN_KEYS.has(key)) throw invalid('the content names a member it may not');
      rest.push([below, depth + 1]);
    }
  }
}

/** The checked fields of a request. */
export class Input {
  readonly #values: Readonly<Record<string, unknown>>;

  constructor(shape: Shape, given: unknown) {
    if (typeof given !== 'object' || given === null || Array.isArray(given)) throw invalid('the content is not an object');
    assertPlain(given);
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(given)) if (!Object.hasOwn(shape, key)) throw invalid('the content has a field this request does not take');
    for (const [key, kind] of Object.entries(shape)) {
      const value = (given as Record<string, unknown>)[key];
      if (value === undefined) {
        if (!kind.endsWith('?')) throw invalid(`${key} is missing`);
        continue;
      }
      values[key] = readField(key, kind, value);
    }
    this.#values = values;
  }

  text(key: string): string {
    return this.#values[key] as string;
  }

  optionalText(key: string): string | undefined {
    return this.#values[key] as string | undefined;
  }

  bytes(key: string): Uint8Array | undefined {
    return this.#values[key] as Uint8Array | undefined;
  }

  integer(key: string): number {
    return this.#values[key] as number;
  }

  optionalInteger(key: string): number | undefined {
    return this.#values[key] as number | undefined;
  }

  flag(key: string): boolean {
    return this.#values[key] === true;
  }

  texts(key: string): readonly string[] | undefined {
    return this.#values[key] as readonly string[] | undefined;
  }

  json(key: string): JsonObject {
    return this.#values[key] as JsonObject;
  }

  has(key: string): boolean {
    return this.#values[key] !== undefined;
  }

  /** The page asked for, at most 100 at a time. */
  page(): { readonly limit: number; readonly cursor?: string } {
    const limit = this.optionalInteger('limit') ?? 50;
    if (limit < 1 || limit > 100) throw invalid('limit is a whole number from 1 to 100');
    const cursor = this.optionalText('cursor');
    return { limit, ...(cursor === undefined ? {} : { cursor }) };
  }
}

function readField(key: string, kind: FieldKind, value: unknown): unknown {
  const wrong = (what: string): PlatformError => invalid(`${key} is not ${what}`);
  switch (kind.replace('?', '')) {
    case 'text':
      if (typeof value !== 'string' || value === '' || value.length > MAX_TEXT) throw wrong('a usable text');
      return value;
    case 'document':
      if (typeof value !== 'string' || value === '' || value.length > MAX_DOCUMENT) throw wrong('a document of a usable length');
      return value;
    case 'bytes': {
      if (typeof value !== 'string' || value === '' || value.length > MAX_BASE64 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw wrong('a file of up to 4 MiB in Base64');
      return new Uint8Array(Buffer.from(value, 'base64'));
    }
    case 'reason':
      if (typeof value !== 'string' || value.trim().length < 3 || value.length > 2000) throw wrong('a reason of 3 to 2000 characters');
      return value.trim();
    case 'integer': {
      // A query holds texts only.
      const number = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
      if (!Number.isSafeInteger(number) || (number as number) < 0) throw wrong('a whole number');
      return number;
    }
    case 'flag':
      if (typeof value !== 'boolean') throw wrong('true or false');
      return value;
    case 'texts':
      if (!Array.isArray(value) || value.length > 200 || value.some((item) => typeof item !== 'string' || item.length > 512)) throw wrong('a list of texts');
      return value;
    default:
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong('an object');
      return value;
  }
}
