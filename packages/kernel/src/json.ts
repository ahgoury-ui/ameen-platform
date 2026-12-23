import { ErrorCodes, PlatformError } from './errors.js';
import { isPlainObject } from './freeze.js';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;
export type JsonArray = readonly JsonValue[];
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** A JSON Schema document. Validation belongs to the package that owns the data. */
export type JsonSchema = JsonObject;

/** RFC 6901 pointer, such as `/items/0/amount`. */
export type JsonPointer = string;

const MAX_DEPTH = 64;

/**
 * One text for one value: object keys sorted by code unit, no whitespace, numbers and strings as
 * `JSON.stringify` writes them (the form RFC 8785 specifies). Every hash and signature over
 * structured data is taken over this text, so two packages always hash the same bytes.
 * Refused, never silently changed: non-finite numbers, bigint, functions, symbols, class instances,
 * `undefined` anywhere but as an object property, array holes, symbol-keyed and accessor properties,
 * and nesting deeper than 64 (which also stops cycles). An `undefined` property is omitted, as JSON
 * does. `-0` is written `0`. Keys are compared as written: no Unicode normalisation is applied, so
 * two spellings of one visible text are two keys, each kept.
 */
export function canonicalJson(value: unknown): string {
  return write(value, 0);
}

function write(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw invalid('nesting is too deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid('number is not finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return writeArray(value, depth);
  if (!isPlainObject(value)) throw invalid(typeof value === 'object' ? 'only plain objects are JSON values' : `${typeof value} is not a JSON value`);
  if (Object.getOwnPropertySymbols(value).length > 0) throw invalid('symbol keys are not JSON');
  const members: string[] = [];
  for (const key of Object.keys(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) throw invalid('accessor properties are not JSON values');
    if (descriptor.value !== undefined) members.push(`${JSON.stringify(key)}:${write(descriptor.value, depth + 1)}`);
  }
  return `{${members.join(',')}}`;
}

function writeArray(value: readonly unknown[], depth: number): string {
  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw invalid('array has a hole');
    items.push(write(value[index], depth + 1));
  }
  return `[${items.join(',')}]`;
}

function invalid(reason: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `canonical JSON: ${reason}`);
}
