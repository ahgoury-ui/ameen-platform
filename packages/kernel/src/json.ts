import { ErrorCodes, PlatformError } from './errors.js';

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
 * Refused: values JSON cannot carry (non-finite numbers, bigint, functions, symbols, class instances,
 * `undefined` outside an object property) and nesting deeper than 64. An `undefined` property is omitted.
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
  if (Array.isArray(value)) return `[${value.map((item) => write(item, depth + 1)).join(',')}]`;
  if (typeof value !== 'object') throw invalid(`${typeof value} is not a JSON value`);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw invalid('only plain objects are JSON values');
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${write(record[key], depth + 1)}`);
  return `{${members.join(',')}}`;
}

function invalid(reason: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `canonical JSON: ${reason}`);
}
