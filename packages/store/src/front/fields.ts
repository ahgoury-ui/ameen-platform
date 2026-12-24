import type { JsonObject, JsonPrimitive } from '@ameen/kernel';
import { encodeText } from './text.js';

/**
 * Filtering and sorting on JSON fields, the same on every backend. Each top-level field with a
 * primitive value is copied into an index object as text whose plain order is the order of the
 * values: null, then false, true, numbers by size, strings by code point. Equal text means equal
 * value, so `1` never matches `'1'`, and a missing field never matches `null`.
 */
export type FieldFilter = readonly (readonly [field: string, value: string])[];

export function encodeValue(value: JsonPrimitive): string {
  if (value === null) return '0';
  if (typeof value === 'boolean') return value ? '11' : '10';
  if (typeof value === 'number') return `2${sortableNumber(value)}`;
  return `3${encodeText(value).replace(/\p{Surrogate}/gu, (unit) => `\u0001\u0003${unit.charCodeAt(0).toString(16)}`)}`;
}

/** The IEEE 754 bits in hexadecimal, arranged so that text order is numeric order. */
function sortableNumber(value: number): string {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value + 0);
  const negative = ((bytes[0] as number) & 0x80) !== 0;
  for (let index = 0; index < 8; index += 1) {
    const byte = bytes[index] as number;
    bytes[index] = negative ? ~byte : index === 0 ? byte | 0x80 : byte;
  }
  return bytes.toString('hex');
}

/** A field name as letters and digits only: safe as a JSON path label in every database. */
export function encodeField(name: string): string {
  return `f${Buffer.from(name, 'utf16le').toString('hex')}`;
}

export function indexFields(value: JsonObject): string {
  const index: Record<string, string> = {};
  for (const [name, member] of Object.entries(value)) {
    if (member === null || ['string', 'number', 'boolean'].includes(typeof member)) index[encodeField(name)] = encodeValue(member as JsonPrimitive);
  }
  return JSON.stringify(index);
}

export function encodeFilter(filter: Readonly<Record<string, JsonPrimitive>> | undefined): FieldFilter {
  return Object.entries(filter ?? {}).map(([name, value]) => [encodeField(name), encodeValue(value)]);
}
