/**
 * The small schema language the pack format is written in. A schema checks a parsed JSON value and
 * reports every problem with its place; objects are closed, so a key nobody knows is a problem.
 * Values are never changed. Why this and not a JSON Schema library: decision 0032.
 */
import { ErrorCodes, PlatformError, isPlainObject, type JsonValue } from './kernel.js';

export interface Issue {
  /** The file, and the place inside it. */
  readonly path: string;
  readonly message: string;
}

const MAX_ISSUES = 100;

export class Issues {
  readonly list: Issue[] = [];

  add(path: string, message: string): void {
    if (this.list.length < MAX_ISSUES) this.list.push({ path, message });
  }

  /** Refuses with everything found, when there is anything. */
  refuse(what: string): void {
    if (this.list.length === 0) return;
    const shown = this.list.slice(0, 20).map(({ path, message }) => `${path}: ${message}`);
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${what} is not valid:\n${shown.join('\n')}`, { details: { issues: [...this.list] } });
  }
}

export interface Schema<T> {
  check(value: unknown, path: string, issues: Issues): void;
  /** Never set: carries the type. */
  readonly type?: T;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;
type Fields = Readonly<Record<string, Schema<unknown>>>;
type Read<R extends Fields, O extends Fields> = { readonly [K in keyof R]: Infer<R[K]> } & { readonly [K in keyof O]?: Infer<O[K]> };

const schema = <T>(check: Schema<T>['check']): Schema<T> => ({ check });

export const text = (max: number, pattern?: RegExp, what = `a text of 1 to ${max} characters`): Schema<string> =>
  schema((value, path, issues) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > max || !value.isWellFormed() || (pattern && !pattern.test(value))) issues.add(path, `must be ${what}`);
  });

export const integer = (min: number, max: number): Schema<number> =>
  schema((value, path, issues) => {
    if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) issues.add(path, `must be a whole number from ${min} to ${max}`);
  });

export const number: Schema<number> = schema((value, path, issues) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) issues.add(path, 'must be a number');
});

export const boolean: Schema<boolean> = schema((value, path, issues) => {
  if (typeof value !== 'boolean') issues.add(path, 'must be true or false');
});

export const oneOf = <const V extends readonly (string | number | boolean)[]>(values: V): Schema<V[number]> =>
  schema((value, path, issues) => {
    if (!values.includes(value as never)) issues.add(path, `must be one of ${values.join(', ')}`);
  });

export const list = <T>(item: Schema<T>, min: number, max: number): Schema<readonly T[]> =>
  schema((value, path, issues) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) return issues.add(path, `must be a list of ${min} to ${max} items`);
    value.forEach((entry, index) => item.check(entry, `${path}[${index}]`, issues));
  });

/** A closed object. */
export function object<R extends Fields, O extends Fields = Record<never, never>>(required: R, optional?: O): Schema<Read<R, O>> {
  return schema((value, path, issues) => {
    if (!isPlainObject(value)) return issues.add(path, 'must be an object');
    for (const key of Object.keys(value)) {
      const field = Object.hasOwn(required, key) ? required[key] : optional && Object.hasOwn(optional, key) ? optional[key] : undefined;
      if (field) field.check(value[key], `${path}.${key}`, issues);
      else issues.add(`${path}.${key}`, 'unknown key');
    }
    for (const key of Object.keys(required)) if (!Object.hasOwn(value, key)) issues.add(`${path}.${key}`, 'is missing');
  });
}

/** An object whose keys are data. */
export const record = <T>(key: RegExp, item: Schema<T>, max: number): Schema<Readonly<Record<string, T>>> =>
  schema((value, path, issues) => {
    if (!isPlainObject(value)) return issues.add(path, 'must be an object');
    const names = Object.keys(value);
    if (names.length > max) issues.add(path, `has more than ${max} entries`);
    for (const name of names) {
      if (!key.test(name) || RESERVED.has(name)) issues.add(`${path}.${name.slice(0, 64)}`, 'is not a usable name');
      else item.check(value[name], `${path}.${name}`, issues);
    }
  });

/** Names that mean something to the language: never the key of anything. */
export const RESERVED: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 16;

function checkJson(value: unknown, path: string, depth: number, issues: Issues): void {
  if (depth > MAX_DEPTH) return issues.add(path, `nests deeper than ${MAX_DEPTH}`);
  if (Array.isArray(value)) return value.forEach((entry, index) => checkJson(entry, `${path}[${index}]`, depth + 1, issues));
  if (!isPlainObject(value)) {
    if (typeof value === 'string' && !value.isWellFormed()) issues.add(path, 'is not well-formed text');
    return;
  }
  for (const [name, entry] of Object.entries(value)) {
    if (RESERVED.has(name)) issues.add(path, 'holds a name that is not usable');
    else checkJson(entry, `${path}.${name}`, depth + 1, issues);
  }
}

/** Any JSON value, within a depth and without names that mean something to the language. */
export const json: Schema<JsonValue> = schema((value, path, issues) => checkJson(value, path, 0, issues));

export const jsonObject: Schema<Readonly<Record<string, JsonValue>>> = schema((value, path, issues) => {
  if (!isPlainObject(value)) issues.add(path, 'must be an object');
  else checkJson(value, path, 0, issues);
});

/** `first`, and then `also` when nothing was wrong so far. */
export const refine = <T>(first: Schema<T>, also: (value: T, path: string, issues: Issues) => void): Schema<T> =>
  schema((value, path, issues) => {
    const before = issues.list.length;
    first.check(value, path, issues);
    if (issues.list.length === before) also(value as T, path, issues);
  });
