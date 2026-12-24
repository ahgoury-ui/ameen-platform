/**
 * A JSON reader for text that comes from outside and is about to be trusted: a token header, a
 * token payload, a published key set. Unlike `JSON.parse` it refuses a member name that occurs
 * twice in one object (two readers could each believe a different one), and it bounds nesting and
 * the number of values. Objects come back without a prototype, so no member name is special.
 */
import { invalid } from './common.js';

export interface JsonBounds {
  readonly maxDepth: number;
  readonly maxValues: number;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WHITESPACE = /[ \t\n\r]*/y;

class Reader {
  position = 0;
  values = 0;

  constructor(
    readonly text: string,
    readonly bounds: JsonBounds,
  ) {}

  fail(what: string): never {
    throw invalid(`JSON: ${what} at character ${this.position}`);
  }

  skip(): void {
    WHITESPACE.lastIndex = this.position;
    WHITESPACE.exec(this.text);
    this.position = WHITESPACE.lastIndex;
  }

  expect(character: string): void {
    if (this.text[this.position] !== character) this.fail(`expected "${character}"`);
    this.position += 1;
  }

  string(): string {
    const start = this.position;
    if (this.text[start] !== '"') this.fail('expected a text');
    let end = start + 1;
    while (end < this.text.length && this.text[end] !== '"') end += this.text[end] === '\\' ? 2 : 1;
    if (end >= this.text.length) this.fail('a text does not end');
    this.position = end + 1;
    try {
      return JSON.parse(this.text.slice(start, end + 1)) as string;
    } catch {
      return this.fail('a text is not valid');
    }
  }

  number(): number {
    NUMBER.lastIndex = this.position;
    const match = NUMBER.exec(this.text);
    if (!match) this.fail('expected a value');
    this.position = NUMBER.lastIndex;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) this.fail('a number is out of range');
    return value;
  }

  literal(word: string, value: boolean | null): boolean | null {
    if (!this.text.startsWith(word, this.position)) this.fail('expected a value');
    this.position += word.length;
    return value;
  }

  object(depth: number): Record<string, unknown> {
    const result = Object.create(null) as Record<string, unknown>;
    this.position += 1;
    this.skip();
    if (this.text[this.position] === '}') return (this.position += 1), result;
    for (;;) {
      this.skip();
      const name = this.string();
      if (Object.hasOwn(result, name)) this.fail('a member name occurs twice');
      this.skip();
      this.expect(':');
      result[name] = this.value(depth + 1);
      this.skip();
      if (this.text[this.position] === '}') return (this.position += 1), result;
      this.expect(',');
    }
  }

  array(depth: number): unknown[] {
    const result: unknown[] = [];
    this.position += 1;
    this.skip();
    if (this.text[this.position] === ']') return (this.position += 1), result;
    for (;;) {
      result.push(this.value(depth + 1));
      this.skip();
      if (this.text[this.position] === ']') return (this.position += 1), result;
      this.expect(',');
    }
  }

  value(depth: number): unknown {
    if (depth > this.bounds.maxDepth) this.fail('nesting is too deep');
    if ((this.values += 1) > this.bounds.maxValues) this.fail('too many values');
    this.skip();
    switch (this.text[this.position]) {
      case '{':
        return this.object(depth);
      case '[':
        return this.array(depth);
      case '"':
        return this.string();
      case 't':
        return this.literal('true', true);
      case 'f':
        return this.literal('false', false);
      case 'n':
        return this.literal('null', null);
      default:
        return this.number();
    }
  }
}

/** `validation_failed` for anything that is not one JSON value within the bounds. */
export function parseStrictJson(text: string, bounds: JsonBounds): unknown {
  const reader = new Reader(text, bounds);
  const value = reader.value(1);
  reader.skip();
  if (reader.position !== text.length) reader.fail('text after the value');
  return value;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
