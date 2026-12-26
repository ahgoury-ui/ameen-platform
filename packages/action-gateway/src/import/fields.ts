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

/** How much of one document, or of one list of tools, is looked at: every property, part, choice and media type counts, each time it is looked at. */
export const MAX_PARTS = 300_000;
const MAX_PROPERTIES = 1000;
const MAX_MERGED = 100;
const MAX_REFERENCE = 512;

interface Shape {
  readonly type: string | undefined;
  readonly schema: JsonObject;
  readonly properties: ReadonlyMap<string, JsonValue>;
  readonly required: ReadonlySet<string>;
}

/**
 * What is still allowed to be looked at in one document, and what was found already. A small
 * document can name one part of itself so often that it stands for a very large one: each part is
 * worked out once, and whatever is done with it again is counted again.
 */
export class Budget {
  #left: number;
  readonly #places = new WeakMap<object, Map<string, JsonValue | undefined>>();
  readonly shapes = new WeakMap<object, Shape | LeftOut['reason']>();
  readonly singles = new WeakMap<object, Single | undefined>();
  /** Schemas that are being worked out. One that is met again adds itself to itself. */
  readonly open = new Set<object>();
  constructor(parts: number = MAX_PARTS) {
    this.#left = parts;
  }
  spend(parts = 1): void {
    this.#left -= parts;
    if (this.#left < 0) throw fail('validation_failed', 'document_too_complex');
  }
  at(root: JsonValue, reference: string): JsonValue | undefined {
    if (!isRecord(root)) return undefined;
    let known = this.#places.get(root);
    if (!known) this.#places.set(root, (known = new Map()));
    if (!known.has(reference)) known.set(reference, at(root, reference));
    return known.get(reference);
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
    if (reference.length > MAX_REFERENCE) return 'reference_unusable';
    current = budget.at(root, reference);
  }
  return 'reference_unusable';
}

/** One schema with what `allOf` adds to it, and the one real branch of a choice between something and nothing. */
function shapeOf(root: JsonValue, value: unknown, budget: Budget, hops = 0): Shape | LeftOut['reason'] {
  const schema = resolve(root, value, budget);
  if (typeof schema === 'string') return schema;
  const known = budget.shapes.get(schema);
  if (known !== undefined) return known;
  if (hops > MAX_HOPS || budget.open.has(schema)) return 'too_deep';
  budget.open.add(schema);
  const found = madeOf(root, schema, budget, hops);
  budget.open.delete(schema);
  // How deep is too deep depends on where one comes from, so that is worked out each time, and counted.
  if (found !== 'too_deep') budget.shapes.set(schema, found);
  return found;
}

function madeOf(root: JsonValue, schema: JsonObject, budget: Budget, hops: number): Shape | LeftOut['reason'] {
  for (const word of ['oneOf', 'anyOf'] as const) {
    const choices = schema[word];
    if (choices === undefined) continue;
    if (!Array.isArray(choices)) return 'choice';
    budget.spend(choices.length);
    const real = (choices as readonly JsonValue[]).filter((one) => !(isRecord(one) && one['type'] === 'null'));
    return real.length === 1 ? shapeOf(root, real[0], budget, hops + 1) : 'choice';
  }
  const properties = new Map<string, JsonValue>();
  const required = new Set<string>();
  const add = (names: readonly string[], valueOf: (name: string) => JsonValue): boolean => {
    budget.spend(names.length);
    if (names.length > MAX_PROPERTIES) return false;
    for (const name of names) properties.set(name, valueOf(name));
    return properties.size <= MAX_PROPERTIES;
  };
  const need = (names: Iterable<unknown>, count: number): void => {
    budget.spend(count);
    for (const name of names) if (typeof name === 'string') required.add(name);
  };
  const own = schema['properties'];
  if (isRecord(own) && !add(Object.keys(own), (name) => own[name] as JsonValue)) return 'too_many';
  if (Array.isArray(schema['required'])) need(schema['required'] as readonly unknown[], schema['required'].length);
  const given = (Array.isArray(schema['type']) ? (schema['type'] as readonly unknown[]) : [schema['type']]).slice(0, 10);
  const types = given.filter((type): type is string => typeof type === 'string' && type !== 'null');
  let type = types.length === 1 ? types[0] : undefined;
  if (Array.isArray(schema['allOf'])) {
    const parts = schema['allOf'] as readonly JsonValue[];
    if (parts.length > MAX_MERGED) return 'too_many';
    for (const part of parts) {
      const more = shapeOf(root, part, budget, hops + 1);
      if (typeof more === 'string') return more;
      if (!add([...more.properties.keys()], (name) => more.properties.get(name) as JsonValue)) return 'too_many';
      need(more.required, more.required.size);
      type ??= more.type;
    }
  }
  return { type: type ?? (properties.size > 0 ? 'object' : schema['items'] !== undefined ? 'array' : Array.isArray(schema['enum']) ? 'string' : undefined), schema, properties, required };
}

type Single = Pick<ImportedField, 'type' | 'values' | 'minimum' | 'maximum' | 'description'>;

const bound = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function valueOf(type: string, schema: JsonObject): Omit<Single, 'description'> | undefined {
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

/** The one value a schema stands for, worked out once however often it is named. */
function single({ type, schema }: Shape, budget: Budget): Single | undefined {
  if (type === undefined) return undefined;
  if (!budget.singles.has(schema)) {
    const value = valueOf(type, schema);
    budget.singles.set(schema, value && { ...value, description: shownText(schema['description'], 300) });
  }
  return budget.singles.get(schema);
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
  const isFull = (): boolean => leftOut.length >= MAX_FIELDS;
  const leave = (pointer: string, reason: LeftOut['reason'], required: boolean): void => {
    if (!isFull()) leftOut.push({ pointer, reason, required });
  };
  const visit = (part: unknown, pointer: string, name: string, required: boolean, level: number): void => {
    if (level > MAX_LEVELS) return leave(pointer, 'too_deep', required);
    const shape = shapeOf(root, part, budget);
    if (typeof shape === 'string') return leave(pointer, shape, required);
    if (shape.type === 'object') {
      if (shape.properties.size === 0) return leave(pointer, 'free_object', required);
      for (const [key, below] of shape.properties) {
        if (isFull()) return;
        budget.spend();
        const isNeeded = required && shape.required.has(key);
        if (key.length > MAX_NAME || RESERVED.has(key) || shownText(key, MAX_NAME) !== key) leave(pointer, 'name_unusable', isNeeded);
        else visit(below, `${pointer}/${escaped(key)}`, key, isNeeded, level + 1);
      }
      return;
    }
    if (shape.type === 'array') return lists ? visit(shape.schema['items'], `${pointer}/*`, name, required, level + 1) : leave(pointer, 'list', required);
    const found = single(shape, budget);
    if (!found) return leave(pointer, 'unknown_type', required);
    if (fields.length >= MAX_FIELDS) return leave(pointer, 'too_many', required);
    fields.push({ pointer, name, required, ...found });
  };
  visit(value, base, base.split('/').at(-1) ?? '', isRequired, 0);
  // Nothing was looked at after the list was full. Something needed may be among it.
  if (isFull()) leftOut[MAX_FIELDS - 1] = { pointer: base, reason: 'too_many', required: isRequired };
  return { fields, leftOut };
}
