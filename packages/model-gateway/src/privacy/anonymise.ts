/**
 * Replaces personal data with placeholders such as `[ANON_EMAIL_1]` before a model call. What is
 * personal is known in three ways: by its form (detect.ts), by the name of its field (fields.ts),
 * and because the caller or a field elsewhere in the call said so (known.ts).
 */
import { ErrorCodes, type JsonValue } from '@ameen/kernel';
import { fail } from '../common.js';
import { detectPersonalData, joined, type PersonalKind, type Span } from './detect.js';
import { FieldRules, NO_CONTEXT, type FieldContext } from './fields.js';
import { KnownValues } from './known.js';
import { PLACEHOLDER, Placeholders } from './placeholders.js';

const MAX_PASSES = 8;
/** How deep JSON texts inside JSON texts are read. A deeper one is read as plain text. */
const MAX_NESTED_TEXTS = 4;
/** Parts of a name that are ordinary words. */
const NAME_LINKS: ReadonlySet<string> = new Set(['the', 'and', 'for', 'von', 'van', 'der', 'den', 'del', 'bin', 'bint', 'ibn', 'abu', 'mrs', 'miss', 'madam', 'not', 'unknown']);
/** A field's value is looked for in the rest of the call when it has letters, or this many digits. */
const KNOWN_DIGITS = 5;

/** Below these keywords the keys are names that the author of the schema chose; anywhere else they are keywords. */
const NAME_MAPS: ReadonlySet<string> = new Set(['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas', 'dependentRequired']);
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\]:,]/g;

/** A number as digits, without the exponent the runtime prints for large ones. */
const plainNumber = (value: number): string => (Number.isInteger(value) ? BigInt(value).toString() : String(value));

/** The value of a text that is a JSON object or list, as tools often return one. */
function jsonIn(text: string): JsonValue | undefined {
  if (!/^\s*[{[]/.test(text)) return undefined;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

/** Names known for a whole call. Can be shared by the texts of one call. */
export function knownValues(values: readonly string[]): KnownValues {
  const known = new KnownValues();
  for (const value of values) learn(known, value, 'PERSON');
  return known;
}

/** A person is also met by one of their names alone. */
function learn(known: KnownValues, value: string, kind: PersonalKind): void {
  const text = value.trim();
  known.add(text, kind);
  if (kind !== 'PERSON') return;
  for (const part of text.split(/\s+/)) if (part.length >= 3 && !NAME_LINKS.has(part.toLowerCase().replace(/\W+$/, ''))) known.add(part, kind);
}

export class Anonymiser {
  readonly placeholders = new Placeholders();
  readonly #known: KnownValues;
  /** Pieces in which every detector found nothing. The last look need not search them again. */
  readonly #searched = new Set<string>();
  /** Numbers left as they are on purpose: those of a schema, and of fields a tool declared as plain. */
  readonly #left = new Set<string>();

  constructor(known: KnownValues = new KnownValues()) {
    this.#known = known;
  }

  /** Collects the values of personal fields, so that they are also found in the free text around them. Before the first text. */
  collect(value: JsonValue, rules: FieldRules, context: FieldContext = NO_CONTEXT, nested = 0): void {
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value);
      if (context.kind) {
        if (text.trim().length > 1 && (/\p{L}/u.test(text) || text.replace(/\P{Nd}/gu, '').length >= KNOWN_DIGITS)) learn(this.#known, text, context.kind);
        return;
      }
      const inner = typeof value === 'string' && nested < MAX_NESTED_TEXTS ? jsonIn(value) : undefined;
      if (inner !== undefined) this.collect(inner, rules, context, nested + 1);
    } else if (Array.isArray(value)) for (const item of value as readonly JsonValue[]) this.collect(item, rules, context, nested);
    else if (typeof value === 'object' && value !== null) for (const [key, item] of Object.entries(value)) this.collect(item, rules, rules.below(key, context), nested);
  }

  /** Text without personal data. What is left between two replacements is looked at again, until nothing is found. */
  text(text: string, pass = 0): string {
    if (text === '') return text;
    const literals = [...text.matchAll(PLACEHOLDER)].map((match): Span => ({ start: match.index, end: match.index + match[0].length, kind: 'LITERAL' }));
    const spans = joined([...this.#known.spans(text), ...literals, ...detectPersonalData(text)]);
    if (spans.length === 0) {
      this.#searched.add(text);
      return text;
    }
    if (pass >= MAX_PASSES) throw fail(ErrorCodes.VALIDATION_FAILED, 'anonymisation_unfinished');
    const parts: string[] = [];
    let from = 0;
    for (const span of spans) {
      parts.push(this.text(text.slice(from, span.start), pass + 1), this.placeholders.token(span.kind, text.slice(span.start, span.end)));
      from = span.end;
    }
    return parts.join('') + this.text(text.slice(from), pass + 1);
  }

  /** A structure without personal data, field names included. */
  json(value: JsonValue, rules: FieldRules, context: FieldContext = NO_CONTEXT, nested = 0): JsonValue {
    if (typeof value === 'string') return this.#string(value, rules, context, nested);
    if (typeof value === 'number') return this.#number(value, plainNumber(value), context) ?? value;
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.json(item, rules, context, nested));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.text(key), this.json(item, rules, rules.below(key, context), nested)]));
  }

  #string(value: string, rules: FieldRules, context: FieldContext, nested: number): string {
    if (context.kind) return value.trim() === '' ? value : this.placeholders.token(context.kind, value);
    return nested < MAX_NESTED_TEXTS && jsonIn(value) !== undefined ? this.#jsonText(value, rules, context, nested + 1) : this.text(value);
  }

  /** The placeholder for a number, or `undefined` when it stays. */
  #number(value: number | string, digits: string, { kind, plain }: FieldContext): string | undefined {
    if (kind) return this.placeholders.token(kind, value);
    if (plain) this.#left.add(digits.replace('-', ''));
    return plain || detectPersonalData(digits).length === 0 ? undefined : this.placeholders.token('NUMBER', value);
  }

  /** The same for a structure that is a text. Only what is replaced changes: every other character, the way numbers are written included, stays. */
  #jsonText(text: string, rules: FieldRules, context: FieldContext, nested: number): string {
    const outer: { readonly context: FieldContext; readonly list: boolean }[] = [];
    let [here, isKey] = [{ context, list: true }, false];
    let current = context;
    return text.replace(TOKENS, (token) => {
      if (token === '{' || token === '[') {
        outer.push(here);
        here = { context: current, list: token === '[' };
        isKey = token === '{';
      } else if (token === '}' || token === ']') here = outer.pop() ?? here;
      else if (token === ',') [isKey, current] = [!here.list, here.context];
      else if (token === ':') isKey = false;
      else if (isKey) {
        const key = JSON.parse(token) as string;
        current = rules.below(key, here.context);
        return written(key, this.text(key), token);
      } else if (token.startsWith('"')) {
        const value = JSON.parse(token) as string;
        return written(value, this.#string(value, rules, current, nested), token);
      } else {
        const value = Number(token);
        // A long number would lose its last digits as a value, so it is kept, and put back, as they are written.
        const exact = !Number.isInteger(value) || Number.isSafeInteger(value) || /e/i.test(token);
        const replaced = this.#number(exact ? value : token, exact ? plainNumber(value) : token, current);
        return replaced === undefined ? token : JSON.stringify(replaced);
      }
      return token;
    });
  }

  /**
   * A JSON Schema. Its texts are cleaned, and so are the names its author chose, alike wherever they
   * appear. Its numbers are limits and choices that the author wrote, not customer data: they stay.
   */
  schema(value: JsonValue, keyword = ''): JsonValue {
    if (typeof value === 'string') return keyword === 'required' || keyword === 'dependentRequired' || keyword === '$ref' ? this.name(value) : this.text(value);
    if (typeof value === 'number') this.#left.add(plainNumber(value).replace('-', ''));
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.schema(item, keyword));
    if (typeof value !== 'object' || value === null) return value;
    const names = NAME_MAPS.has(keyword);
    const inner = keyword === 'dependentRequired' ? 'required' : '';
    return Object.fromEntries(Object.entries(value).map(([key, item]) => (names ? [this.name(key), this.schema(item, inner)] : [key, this.schema(item, key)])));
  }

  /** A name in which providers do not accept brackets. */
  name(name: string): string {
    return this.text(name).replace(PLACEHOLDER, (token) => token.replace(/[[\]]/g, ''));
  }

  /**
   * The last look at what is about to be sent, whatever built it. It walks the finished body and
   * refuses when a detector still finds something outside the placeholders. `trusted` are texts
   * from the operator's configuration, such as the name of the model, which may look like a number.
   */
  assertClean(value: JsonValue, trusted: ReadonlySet<string> = new Set()): void {
    if (typeof value === 'string') {
      if (!trusted.has(value)) for (const piece of this.placeholders.outside(value)) this.#assertPiece(piece);
    } else if (typeof value === 'number') this.#assertPiece(plainNumber(value));
    else if (Array.isArray(value)) for (const item of value as readonly JsonValue[]) this.assertClean(item, trusted);
    else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        this.assertClean(key);
        this.assertClean(item, trusted);
      }
    }
  }

  #assertPiece(piece: string): void {
    if (this.#searched.has(piece)) return;
    const found = detectPersonalData(piece, { labels: false }).some(({ start, end }) => !this.#left.has(piece.slice(start, end)));
    if (found) throw fail(ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  }
}

const written = (before: string, after: string, token: string): string => (before === after ? token : JSON.stringify(after));
