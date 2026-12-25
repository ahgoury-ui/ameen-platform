/**
 * The fields of a schema somebody else wrote, as a flat list of single values with a pointer to
 * each. The schema is read, never obeyed: its patterns are not run, its examples and defaults are
 * not used, and a reference leads only to another place of the same document, a bounded number of
 * steps, never in a circle. What cannot be read as single values is left out and said to be.
 */
import type { JsonObject, JsonValue, SlotType } from '@ameen/kernel';
import { fail, isRecord } from '../common.js';

export interface ImportedField {
  /** Where the value goes or is found. `*` stands for each item of a list. */
  readonly pointer: string;
  /** The last part of the pointer that is a name, as the document has it. */
  readonly name: string;
  readonly type: SlotType;
  readonly required: boolean;
  /** What the document says about it. For a person who reads it; it goes to no model. */
  readonly description: string;
  readonly values?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface LeftOut {
  readonly pointer: string;
  readonly reason: 'external_reference' | 'reference_unusable' | 'choice' | 'free_object' | 'list' | 'unknown_type' | 'name_unusable' | 'too_deep' | 'too_many';
  readonly required: boolean;
}

export interface Flat {
  readonly fields: readonly ImportedField[];
  readonly leftOut: readonly LeftOut[];
}

const RESERVED: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype', '*', '-', '']);
const MAX_HOPS = 16;
const MAX_LEVELS = 6;
const MAX_FIELDS = 200;
const MAX_NAME = 64;
/** What cannot be seen, or changes the direction of what is seen. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]+/gu;

/** A text of a document as a person may be shown it: on one line, of bounded length, with nothing in it that cannot be seen. */
export function shownText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value.slice(0, max * 4).toWellFormed().replace(UNSEEN, ' ').replace(/\s+/gu, ' ').trim();
  return [...text].slice(0, max).join('');
}

/** What is still allowed to be looked at in one document. A small document can name one part of itself so often that it stands for a very large one. */
export class Budget {
  #left: number;
  constructor(parts: number) {
    this.#left = parts;
  }
  spend(): void {
    this.#left -= 1;
    if (this.#left < 0) throw fail('validation_failed', 'document_too_complex');
  }
}

function at(root: JsonValue, reference: string): JsonValue | undefined {
  let current: unknown = root;
  for (const token of reference.slice(2).split('/')) {
    let name: string;
    try {
      name = decodeURIComponent(token).replace(/~1/g, '/').replace(/~0/g, '~');
    } catch {
      return undefined;
    }
    if (!isRecord(current) || !Object.hasOwn(current, name)) return undefined;
    current = current[name];
  }
  return current as JsonValue;
}

/** The object a value stands for, following references within the document. */
export function resolve(root: JsonValue, value: unknown, budget: Budget): JsonObject | LeftOut['reason'] {
  let current: unknown = value;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    budget.spend();
    if (!isRecord(current)) return 'reference_unusable';
    const reference = current['$ref'];
    if (reference === undefined) return current as JsonObject;
    if (typeof reference !== 'string') return 'reference_unusable';
    if (!reference.startsWith('#/')) return 'external_reference';
    current = at(root, reference);
  }
  return 'reference_unusable';
}

interface Shape {
  readonly type: string | undefined;
  readonly schema: JsonObject;
  readonly properties: ReadonlyMap<string, JsonValue>;
  readonly required: ReadonlySet<string>;
}

/** One schema with what `allOf` adds to it, and the one real branch of a choice between something and nothing. */
function shapeOf(root: JsonValue, value: unknown, budget: Budget, hops = 0): Shape | LeftOut['reason'] {
  const schema = resolve(root, value, budget);
  if (typeof schema === 'string') return schema;
  if (hops > MAX_HOPS) return 'too_deep';
  for (const word of ['oneOf', 'anyOf'] as const) {
    if (schema[word] === undefined) continue;
    const real = Array.isArray(schema[word]) ? (schema[word] as readonly JsonValue[]).filter((one) => !(isRecord(one) && one['type'] === 'null')) : [];
    return real.length === 1 ? shapeOf(root, real[0], budget, hops + 1) : 'choice';
  }
  const properties = new Map<string, JsonValue>(isRecord(schema['properties']) ? (Object.entries(schema['properties']) as [string, JsonValue][]) : []);
  const required = new Set<string>(Array.isArray(schema['required']) ? (schema['required'] as readonly unknown[]).filter((name): name is string => typeof name === 'string') : []);
  const types = (Array.isArray(schema['type']) ? (schema['type'] as readonly unknown[]) : [schema['type']]).filter((type): type is string => typeof type === 'string' && type !== 'null');
  let type = types.length === 1 ? types[0] : undefined;
  if (Array.isArray(schema['allOf'])) {
    for (const part of schema['allOf'] as readonly JsonValue[]) {
      const more = shapeOf(root, part, budget, hops + 1);
      if (typeof more === 'string') return more;
      for (const [name, property] of more.properties) properties.set(name, property);
      for (const name of more.required) required.add(name);
      type ??= more.type;
    }
  }
  return { type: type ?? (properties.size > 0 ? 'object' : schema['items'] !== undefined ? 'array' : Array.isArray(schema['enum']) ? 'string' : undefined), schema, properties, required };
}

const bound = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function single(type: string, schema: JsonObject): Pick<ImportedField, 'type' | 'values' | 'minimum' | 'maximum'> | undefined {
  const [minimum, maximum] = [bound(schema['minimum']), bound(schema['maximum'])];
  const bounds = { ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
  switch (type) {
    case 'boolean': return { type: 'boolean' };
    case 'integer': return { type: 'integer', ...bounds };
    case 'number': return { type: 'number', ...bounds };
    case 'string': {
      const values = schema['enum'];
      if (Array.isArray(values) && values.length > 0 && values.length <= 100 && (values as readonly unknown[]).every((one) => typeof one === 'string' && one.length > 0 && one.length <= 128 && shownText(one, 128) === one)) return { type: 'enum', values: [...new Set(values as readonly string[])] };
      return { type: schema['format'] === 'date' ? 'date' : schema['format'] === 'date-time' ? 'datetime' : 'string' };
    }
    default: return undefined;
  }
}

const escaped = (name: string): string => name.replace(/~/g, '~0').replace(/\//g, '~1');

export interface FlattenOptions {
  readonly root: JsonValue;
  readonly budget: Budget;
  /** Whether lists may be read into: in an answer, but not in what a request carries. */
  readonly lists: boolean;
}

/** Every single value of a schema, below `base`. */
export function flatten({ root, budget, lists }: FlattenOptions, value: unknown, base: string, isRequired = true): Flat {
  const fields: ImportedField[] = [];
  const leftOut: LeftOut[] = [];
  const visit = (part: unknown, pointer: string, name: string, required: boolean, level: number): void => {
    const leave = (reason: LeftOut['reason']): void => void (leftOut.length < MAX_FIELDS && leftOut.push({ pointer, reason, required }));
    if (level > MAX_LEVELS) return leave('too_deep');
    const shape = shapeOf(root, part, budget);
    if (typeof shape === 'string') return leave(shape);
    const { type, schema, properties } = shape;
    if (type === 'object') {
      if (properties.size === 0) return leave('free_object');
      for (const [key, below] of properties) {
        const place = `${pointer}/${escaped(key)}`;
        if (RESERVED.has(key) || key.length > MAX_NAME || shownText(key, MAX_NAME) !== key) leftOut.length < MAX_FIELDS && leftOut.push({ pointer, reason: 'name_unusable', required: required && shape.required.has(key) });
        else visit(below, place, key, required && shape.required.has(key), level + 1);
      }
      return;
    }
    if (type === 'array') return lists ? visit(schema['items'], `${pointer}/*`, name, required, level + 1) : leave('list');
    const found = type === undefined ? undefined : single(type, schema);
    if (!found) return leave('unknown_type');
    if (fields.length >= MAX_FIELDS) return leave('too_many');
    fields.push({ pointer, name, required, description: shownText(schema['description'], 300), ...found });
  };
  visit(value, base, base.split('/').at(-1) ?? '', isRequired, 0);
  return { fields, leftOut };
}
