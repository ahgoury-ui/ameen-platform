/**
 * Replaces personal data with placeholders such as `[ANON_EMAIL_1]` before a model call. What is
 * personal is known in three ways: by its form (detect.ts), by the name of its field (fields.ts),
 * and because the caller or a field elsewhere in the call said so (known.ts). The last holds in full
 * only for what comes from customers and tools: instructions are never changed by what was learned
 * during a call. The table in docs/decisions/0023-anonymisation.md says what is replaced where.
 */
import { ErrorCodes, type JsonValue } from '@ameen/kernel';
import { fail } from '../common.js';
import { detectPersonalData, joined, type PersonalKind, type Span } from './detect.js';
import { FieldRules, NO_CONTEXT, type FieldContext } from './fields.js';
import { KnownValues } from './known.js';
import { luhn } from './numbers.js';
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
/** As deep as the kernel lets a structure be. A deeper one in a text is read as plain text. */
const MAX_DEPTH = 64;
/** Characters of work between two pauses inside one structure. */
const STEP = 8192;
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\]:,]/g;

/** A number as digits, without the exponent the runtime prints for large ones. */
const plainNumber = (value: number): string => (Number.isInteger(value) ? BigInt(value).toString() : String(value));

function isDeep(text: string): boolean {
  let depth = 0;
  for (const [token] of text.matchAll(TOKENS)) {
    if (token === '{' || token === '[') depth += 1;
    else if (token === '}' || token === ']') depth -= 1;
    if (depth > MAX_DEPTH) return true;
  }
  return false;
}

/** The value of a text that is a JSON object or list, as tools often return one. */
function jsonIn(text: string): JsonValue | undefined {
  if (!/^\s*[{[]/.test(text) || isDeep(text)) return undefined;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

/** `instructions`: written by the operator or a pack. `content`: from a customer, a tool or the model. */
export type Origin = 'instructions' | 'content';

/** The values known in a call. Can be shared by the texts of one call. */
export interface Known {
  /** Exactly what the caller named. */
  readonly named: KnownValues;
  /** That, the single words of names, and what was learned from fields. */
  readonly learned: KnownValues;
}

export function knownValues(values: readonly string[]): Known {
  const known: Known = { named: new KnownValues(), learned: new KnownValues() };
  for (const value of values) {
    known.named.add(value, 'PERSON');
    learn(known.learned, value, 'PERSON', 'words');
  }
  return known;
}

/** A person is also met by one of their names alone. */
function learn(known: KnownValues, value: string, kind: PersonalKind, how: 'words' | 'whole'): void {
  known.add(value, kind);
  if (how === 'whole') return;
  for (const part of value.trim().split(/\s+/)) if ([...part].length >= 3 && !NAME_LINKS.has(part.toLowerCase().replace(/\W+$/, ''))) known.add(part, kind);
}

export class Anonymiser {
  readonly placeholders = new Placeholders();
  readonly #known: Known;
  /** Pieces in which every detector found nothing. The last look need not search them again. */
  readonly #searched = new Set<string>();
  /** Numbers left as they are on purpose: those of a schema, fractions in JSON, and fields a tool declared as plain. */
  readonly #left = new Set<string>();
  #work = 0;

  constructor(known: Known = knownValues([])) {
    this.#known = known;
  }

  /** Counts work inside one structure, and says when it is time for a pause. */
  #isDue(chars: number): boolean {
    this.#work += chars;
    if (this.#work < STEP) return false;
    this.#work = 0;
    return true;
  }

  /**
   * Learns the values of personal fields that are to be found in the content around them. Before the
   * first text. Like `json`, it stops from time to time, so that its caller can give way.
   */
  *collect(value: JsonValue, rules: FieldRules, context: FieldContext = NO_CONTEXT, nested = 0): Generator<number, void> {
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value);
      if (this.#isDue(text.length)) yield STEP;
      if (context.kind) return this.#learnField(text, context.kind, context);
      const inner = typeof value === 'string' && nested < MAX_NESTED_TEXTS ? jsonIn(value) : undefined;
      if (inner !== undefined) yield* this.collect(inner, rules, context, nested + 1);
    } else if (Array.isArray(value)) for (const item of value as readonly JsonValue[]) yield* this.collect(item, rules, context, nested);
    else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        if (this.#isDue(key.length)) yield STEP;
        yield* this.collect(item, rules, rules.below(key, context), nested);
      }
    }
  }

  /** Words are learned only from fields that hold a person's name or an address; numbers from every personal field. */
  #learnField(text: string, kind: PersonalKind, { learn: how }: FieldContext): void {
    const digits = text.replace(/\P{Nd}/gu, '').length;
    if (digits >= KNOWN_DIGITS || (how && /\p{L}/u.test(text))) learn(this.#known.learned, text, kind, how ?? 'whole');
  }

  /** Text without personal data. What is left between two replacements is looked at again, until nothing is found. */
  text(text: string, origin: Origin = 'content', pass = 0): string {
    if (text === '') return text;
    const literals = [...text.matchAll(PLACEHOLDER)].map((match): Span => ({ start: match.index, end: match.index + match[0].length, kind: 'LITERAL' }));
    const spans = joined([...(origin === 'content' ? this.#known.learned.spans(text, true) : this.#known.named.spans(text)), ...literals, ...detectPersonalData(text)]);
    if (spans.length === 0) {
      this.#searched.add(text);
      return text;
    }
    if (pass >= MAX_PASSES) throw fail(ErrorCodes.VALIDATION_FAILED, 'anonymisation_unfinished');
    const parts: string[] = [];
    let from = 0;
    for (const span of spans) {
      parts.push(this.text(text.slice(from, span.start), origin, pass + 1), this.placeholders.token(span.kind, text.slice(span.start, span.end)));
      from = span.end;
    }
    return parts.join('') + this.text(text.slice(from), origin, pass + 1);
  }

  /** A structure without personal data, field names included. */
  *json(value: JsonValue, rules: FieldRules, context: FieldContext = NO_CONTEXT, nested = 0): Generator<number, JsonValue> {
    if (typeof value === 'string') return yield* this.#string(value, rules, context, nested);
    if (typeof value === 'number') return this.#number(value, String(value), context) ?? value;
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) {
      const items: JsonValue[] = [];
      for (const item of value as readonly JsonValue[]) items.push(yield* this.json(item, rules, context, nested));
      return items;
    }
    const entries: [string, JsonValue][] = [];
    for (const [key, item] of Object.entries(value)) {
      if (this.#isDue(key.length)) yield STEP;
      entries.push([this.text(key), yield* this.json(item, rules, rules.below(key, context), nested)]);
    }
    return Object.fromEntries(entries);
  }

  *#string(value: string, rules: FieldRules, context: FieldContext, nested: number): Generator<number, string> {
    if (this.#isDue(value.length)) yield STEP;
    if (context.kind) return value.trim() === '' ? value : this.placeholders.token(context.kind, value);
    return nested < MAX_NESTED_TEXTS && jsonIn(value) !== undefined ? yield* this.#jsonText(value, rules, context, nested + 1) : this.text(value);
  }

  /** What a detector would find in a number is not looked for again. */
  #leave(written: string): void {
    for (const { start, end } of detectPersonalData(written)) this.#left.add(written.slice(start, end));
  }

  /** The placeholder for a number, or `undefined` when it stays. `token` is the number as it was written. */
  #number(value: number | string, token: string, { kind, plain }: FieldContext): string | undefined {
    if (kind) return this.placeholders.token(kind, value);
    // Measured or computed: a phone or an id has no fraction.
    const isFraction = /[.e]/i.test(token);
    const digits = typeof value === 'number' ? plainNumber(value) : value;
    if (!isFraction && !(plain && !isCard(digits))) return detectPersonalData(digits).length === 0 ? undefined : this.placeholders.token('NUMBER', value);
    this.#leave(token);
    this.#leave(digits);
    return undefined;
  }

  /** The same for a structure that is a text. Only what is replaced changes: every other character, the way numbers are written included, stays. */
  *#jsonText(text: string, rules: FieldRules, context: FieldContext, nested: number): Generator<number, string> {
    const outer: { readonly context: FieldContext; readonly list: boolean }[] = [];
    let [here, isKey, current, from] = [{ context, list: true }, false, context, 0];
    const parts: string[] = [];
    for (const match of text.matchAll(TOKENS)) {
      const [token] = match;
      let result = token;
      if (token === '{' || token === '[') {
        outer.push(here);
        here = { context: current, list: token === '[' };
        isKey = token === '{';
      } else if (token === '}' || token === ']') here = outer.pop() ?? here;
      else if (token === ',') [isKey, current] = [!here.list, here.context];
      else if (token === ':') isKey = false;
      else if (isKey) {
        const key = JSON.parse(token) as string;
        if (this.#isDue(key.length)) yield STEP;
        current = rules.below(key, here.context);
        result = written(key, this.text(key), token);
      } else if (token.startsWith('"')) {
        const value = JSON.parse(token) as string;
        result = written(value, yield* this.#string(value, rules, current, nested), token);
      } else {
        const replaced = this.#number(numberIn(token), token, current);
        if (replaced !== undefined) result = JSON.stringify(replaced);
      }
      if (result === token) continue;
      parts.push(text.slice(from, match.index), result);
      from = match.index + token.length;
    }
    return parts.join('') + text.slice(from);
  }

  /**
   * A JSON Schema. Its texts are cleaned, and so are the names its author chose, alike wherever they
   * appear. Its numbers are limits and choices that the author wrote, not customer data: they stay.
   */
  schema(value: JsonValue, keyword = ''): JsonValue {
    if (typeof value === 'string') return keyword === 'required' || keyword === 'dependentRequired' || keyword === '$ref' ? this.name(value) : this.text(value, 'instructions');
    if (typeof value === 'number') this.#leave(plainNumber(value));
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.schema(item, keyword));
    if (typeof value !== 'object' || value === null) return value;
    const names = NAME_MAPS.has(keyword);
    const inner = keyword === 'dependentRequired' ? 'required' : '';
    return Object.fromEntries(Object.entries(value).map(([key, item]) => (names ? [this.name(key), this.schema(item, inner)] : [key, this.schema(item, key)])));
  }

  /** A name in which providers do not accept brackets. */
  name(name: string): string {
    return this.text(name, 'instructions').replace(PLACEHOLDER, (token) => token.replace(/[[\]]/g, ''));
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

/** A long number would lose its last digits as a value, so it is kept, and put back, as it is written. */
function numberIn(token: string): number | string {
  const value = Number(token);
  return !Number.isInteger(value) || Number.isSafeInteger(value) || /e/i.test(token) ? value : token;
}

/** With a right check digit and the first digit of a payment card. Without the second, one time in ten a time in milliseconds would do. */
const isCard = (digits: string): boolean => /^[2-6]/.test(digits) && luhn(digits);

const written = (before: string, after: string, token: string): string => (before === after ? token : JSON.stringify(after));
