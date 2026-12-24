/**
 * The part of JSON Schema that structured answers may use, and its check. A keyword that is not
 * supported is refused before the call instead of being ignored after it: an answer is never said
 * to fit a schema of which a part was not looked at. `pattern` is left out on purpose, because a
 * regular expression from a pack could be made to run for ever.
 */
import type { JsonSchema, JsonValue } from '@ameen/kernel';
import { invalid, objectOf, type Plain } from './common.js';

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
/** Said about a value without restricting it. */
const NOTES = new Set(['title', 'description', 'default', 'examples', '$schema', '$id', 'format', 'deprecated']);
const COUNTS = new Set(['minLength', 'maxLength', 'minItems', 'maxItems']);
const BOUNDS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']);
const MAX_DEPTH = 24;
const MAX_NODES = 2000;

function isObject(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keywordFits(keyword: string, value: unknown, below: (schema: unknown) => void): boolean {
  if (NOTES.has(keyword)) return true;
  if (COUNTS.has(keyword)) return Number.isSafeInteger(value) && (value as number) >= 0;
  if (BOUNDS.has(keyword)) return Number.isFinite(value);
  switch (keyword) {
    case 'type':
      return (Array.isArray(value) ? value : [value]).every((type) => TYPES.has(type as string));
    case 'enum':
      return Array.isArray(value) && value.length > 0;
    case 'const':
      return true;
    case 'required':
      return Array.isArray(value) && value.every((name) => typeof name === 'string');
    case 'properties':
      if (!isObject(value)) return false;
      Object.values(value).forEach(below);
      return true;
    case 'additionalProperties':
      if (typeof value !== 'boolean') below(value);
      return true;
    case 'items':
      below(value);
      return true;
    case 'anyOf':
      if (!Array.isArray(value) || value.length === 0) return false;
      value.forEach(below);
      return true;
    default:
      return false;
  }
}

/** `validation_failed` when a schema uses something this module cannot check. */
export function assertSupportedSchema(schema: JsonSchema): void {
  let nodes = 0;
  const visit = (node: unknown, depth: number): void => {
    nodes += 1;
    if (!isObject(node) || depth > MAX_DEPTH || nodes > MAX_NODES) throw invalid('the output schema is not an object schema of bounded size');
    for (const [keyword, value] of Object.entries(node)) {
      if (!keywordFits(keyword, value, (inner) => visit(inner, depth + 1))) throw invalid('the output schema uses a keyword that is not supported');
    }
  };
  visit(schema, 0);
}

function typeMatches(type: unknown, value: JsonValue): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'integer':
      return Number.isInteger(value);
    case 'null':
      return value === null;
    default:
      return typeof value === type;
  }
}

/** Equality of JSON values, whatever the order of the fields. */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (isObject(a)) return isObject(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
  return a === b;
}

const atLeast = (limit: unknown, value: number): boolean => limit === undefined || value >= (limit as number);
const atMost = (limit: unknown, value: number): boolean => limit === undefined || value <= (limit as number);

function objectFits(schema: Plain, value: Plain): boolean {
  const properties = objectOf(schema['properties']);
  if (!((schema['required'] as readonly string[] | undefined) ?? []).every((name) => Object.hasOwn(value, name))) return false;
  return Object.entries(value).every(([key, item]) => {
    if (Object.hasOwn(properties, key)) return fitsSchema(properties[key] as JsonSchema, item as JsonValue);
    const rest = schema['additionalProperties'];
    return rest === undefined || rest === true || (rest !== false && fitsSchema(rest as JsonSchema, item as JsonValue));
  });
}

function numberFits(schema: Plain, value: number): boolean {
  const { minimum, maximum, exclusiveMinimum: above, exclusiveMaximum: below } = schema as Record<string, unknown>;
  return atLeast(minimum, value) && atMost(maximum, value) && (above === undefined || value > (above as number)) && (below === undefined || value < (below as number));
}

/** Whether a value fits a schema that `assertSupportedSchema` accepted. */
export function fitsSchema(schema: JsonSchema, value: JsonValue): boolean {
  const node: Plain = schema;
  const type = node['type'];
  if (type !== undefined && !(Array.isArray(type) ? type : [type]).some((one) => typeMatches(one, value))) return false;
  if ('const' in node && !same(node['const'], value)) return false;
  if (node['enum'] !== undefined && !(node['enum'] as readonly unknown[]).some((one) => same(one, value))) return false;
  if (node['anyOf'] !== undefined && !(node['anyOf'] as readonly JsonSchema[]).some((one) => fitsSchema(one, value))) return false;
  if (typeof value === 'number') return numberFits(node, value);
  if (typeof value === 'string') return atLeast(node['minLength'], [...value].length) && atMost(node['maxLength'], [...value].length);
  if (Array.isArray(value)) {
    const items = node['items'] as JsonSchema | undefined;
    return atLeast(node['minItems'], value.length) && atMost(node['maxItems'], value.length) && (items === undefined || value.every((item: JsonValue) => fitsSchema(items, item)));
  }
  return isObject(value) ? objectFits(node, value) : true;
}
