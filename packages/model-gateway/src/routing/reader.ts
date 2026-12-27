/** Strict reading of settings: every problem is reported with its path, and no problem repeats the value. */
import { ErrorCodes, PlatformError, type ConfigIssue } from '@ameen/kernel';
import type { Plain } from '../common.js';

const isPlain = (value: unknown): value is Plain => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export class Reader {
  readonly issues: ConfigIssue[];
  readonly path: string;
  readonly #value: Plain;

  constructor(value: unknown, path = '', issues: ConfigIssue[] = []) {
    this.path = path;
    this.issues = issues;
    this.#value = isPlain(value) ? value : {};
    if (!isPlain(value)) this.problem('', 'must be a plain object');
  }

  problem(key: string, message: string): void {
    this.issues.push({ path: [this.path, key].filter(Boolean).join('.'), message });
  }

  /** Reports every setting that is not one of these. */
  only(...keys: readonly string[]): this {
    for (const key of Object.keys(this.#value)) if (!keys.includes(key)) this.problem(key, 'unknown setting');
    return this;
  }

  has(key: string): boolean {
    return this.#value[key] !== undefined;
  }

  raw(key: string): unknown {
    return this.#value[key];
  }

  keys(): string[] {
    return Object.keys(this.#value);
  }

  below(key: string): Reader {
    return new Reader(this.#value[key], [this.path, key].filter(Boolean).join('.'), this.issues);
  }

  /** The same for a part that may be left out: then everything in it has its default. */
  belowOrEmpty(key: string): Reader {
    return new Reader(this.#value[key] ?? {}, [this.path, key].filter(Boolean).join('.'), this.issues);
  }

  text(key: string, pattern: RegExp, expected: string, fallback?: string): string {
    const value = this.#value[key] ?? fallback;
    if (typeof value === 'string' && pattern.test(value)) return value;
    this.problem(key, `must be ${expected}`);
    return '';
  }

  optionalText(key: string, pattern: RegExp, expected: string): string | undefined {
    return this.has(key) ? this.text(key, pattern, expected) : undefined;
  }

  oneOf<T extends string>(key: string, values: readonly T[], fallback?: T): T {
    const value = this.#value[key] ?? fallback;
    if (values.includes(value as T)) return value as T;
    this.problem(key, `must be one of: ${values.join(', ')}`);
    return values[0] as T;
  }

  integer(key: string, min: number, max: number, fallback?: number): number {
    const value = this.#value[key] ?? fallback;
    if (Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max) return value as number;
    this.problem(key, `must be a whole number from ${min} to ${max}`);
    return min;
  }

  number(key: string, min: number, max: number, fallback: number): number {
    const value = this.#value[key] ?? fallback;
    if (typeof value === 'number' && value >= min && value <= max) return value;
    this.problem(key, `must be a number from ${min} to ${max}`);
    return min;
  }

  flag(key: string, fallback: boolean): boolean {
    const value = this.#value[key] ?? fallback;
    if (typeof value === 'boolean') return value;
    this.problem(key, 'must be true or false');
    return fallback;
  }

  texts(key: string, pattern: RegExp, expected: string, max = 256): string[] {
    const value = this.#value[key];
    if (Array.isArray(value) && value.length > 0 && value.length <= max && value.every((item) => typeof item === 'string' && pattern.test(item)) && new Set(value).size === value.length) return [...(value as string[])];
    this.problem(key, `must be a list of ${expected}, each once`);
    return [];
  }

  /** `validation_failed` with every problem found so far. */
  settle(label: string): void {
    if (this.issues.length === 0) return;
    const summary = this.issues.map((issue) => `${issue.path || '(root)'}: ${issue.message}`).join('; ');
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `invalid ${label}: ${summary}`, { details: { reason: 'invalid_settings', issues: this.issues } });
  }
}

export const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
export const NAME_TEXT = 'a name of lowercase letters, digits, dots, hyphens and underscores';
