/**
 * What an action says its result looks like, and whether a result does. A small part of JSON
 * Schema with a fixed meaning: `type`, `properties`, `required`, `additionalProperties` (yes or
 * no), `items`, `enum`, `const` and bounds. Everything else is refused when the schema is read,
 * so that a word nobody enforces cannot look as if it held: no `$ref`, no `pattern`, no `format`,
 * no combinations. A check takes time in proportion to the value and to nothing else.
 * Decision 0067.
 */
import { isPlainObject } from './freeze.js';
import { canonicalJson, type JsonObject, type JsonValue } from './json.js';

const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'] as const;
type TypeName = (typeof TYPES)[number];
const WORDS: ReadonlySet<string> = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'minimum', 'maximum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'title', 'description',
]);
const MAX_DEPTH = 16;
const MAX_PARTS = 1000;
const MAX_ENUM = 200;
const RESERVED: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const isCount = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const typesOf = (schema: JsonObject): readonly TypeName[] => {
  const type = schema['type'];
  return (type === undefined ? [] : Array.isArray(type) ? type : [type]) as readonly TypeName[];
};

function wordProblem(schema: Record<string, unknown>): string | undefined {
  const unknown = Object.keys(schema).find((key) => !WORDS.has(key));
  if (unknown !== undefined) return `${unknown.slice(0, 64)} is not a word of a result schema`;
  const { type, required, additionalProperties, enum: values, minimum, maximum } = schema;
  const types: readonly unknown[] = Array.isArray(type) ? type : type === undefined ? [] : [type];
  if (types.some((one) => !(TYPES as readonly unknown[]).includes(one)) || (Array.isArray(type) && type.length === 0)) return 'type is not a type of JSON';
  if (required !== undefined && (!Array.isArray(required) || required.length > MAX_PARTS || required.some((name) => typeof name !== 'string'))) return 'required must list names';
  if (additionalProperties !== undefined && typeof additionalProperties !== 'boolean') return 'additionalProperties must be true or false';
  if (values !== undefined && (!Array.isArray(values) || values.length === 0 || values.length > MAX_ENUM)) return `enum must list 1 to ${MAX_ENUM} values`;
  if ([minimum, maximum].some((bound) => bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound)))) return 'a bound must be a number';
  if (['minLength', 'maxLength', 'minItems', 'maxItems'].some((name) => schema[name] !== undefined && !isCount(schema[name]))) return 'a length must be a whole number';
  return undefined;
}

/** Why a schema cannot be used, or `undefined` when it can. */
export function resultSchemaProblem(schema: unknown): string | undefined {
  let parts = 0;
  const visit = (part: unknown, depth: number): string | undefined => {
    parts += 1;
    if (depth > MAX_DEPTH || parts > MAX_PARTS) return 'the schema is too deep or too large';
    if (!isPlainObject(part)) return 'a schema must be an object';
    const problem = wordProblem(part);
    if (problem !== undefined) return problem;
    const { properties, items } = part;
    if (items !== undefined) {
      const inside = visit(items, depth + 1);
      if (inside !== undefined) return inside;
    }
    if (properties === undefined) return undefined;
    if (!isPlainObject(properties)) return 'properties must be an object';
    for (const [name, value] of Object.entries(properties)) {
      if (RESERVED.has(name)) return 'a property has a reserved name';
      const inside = visit(value, depth + 1);
      if (inside !== undefined) return inside;
    }
    return undefined;
  };
  return visit(schema, 0);
}

function isOfType(type: TypeName, value: JsonValue): boolean {
  switch (type) {
    case 'null': return value === null;
    case 'array': return Array.isArray(value);
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'integer': return Number.isInteger(value);
    default: return typeof value === type;
  }
}

function withinBounds(schema: JsonObject, value: JsonValue): boolean {
  const between = (measure: number, low: string, high: string): boolean => measure >= ((schema[low] as number | undefined) ?? -Infinity) && measure <= ((schema[high] as number | undefined) ?? Infinity);
  if (typeof value === 'number') return between(value, 'minimum', 'maximum');
  if (typeof value === 'string') return between(value.length, 'minLength', 'maxLength');
  return !Array.isArray(value) || between(value.length, 'minItems', 'maxItems');
}

/** Whether a value is what the schema says. The schema is one `resultSchemaProblem` found nothing wrong with. */
export function fitsResultSchema(schema: JsonObject, value: JsonValue): boolean {
  const types = typesOf(schema);
  if (types.length > 0 && !types.some((type) => isOfType(type, value))) return false;
  if (schema['const'] !== undefined && canonicalJson(schema['const']) !== canonicalJson(value)) return false;
  const choices = schema['enum'] as readonly JsonValue[] | undefined;
  if (choices && !choices.some((choice) => canonicalJson(choice) === canonicalJson(value))) return false;
  if (!withinBounds(schema, value)) return false;
  if (Array.isArray(value)) {
    const items = schema['items'] as JsonObject | undefined;
    return items === undefined || (value as readonly JsonValue[]).every((item) => fitsResultSchema(items, item));
  }
  if (typeof value !== 'object' || value === null) return true;
  const record = value as JsonObject;
  const properties = (schema['properties'] ?? {}) as Readonly<Record<string, JsonObject>>;
  if (((schema['required'] ?? []) as readonly string[]).some((name) => !Object.hasOwn(record, name))) return false;
  if (schema['additionalProperties'] === false && Object.keys(record).some((name) => !Object.hasOwn(properties, name))) return false;
  return Object.entries(properties).every(([name, part]) => !Object.hasOwn(record, name) || fitsResultSchema(part, record[name] as JsonValue));
}
