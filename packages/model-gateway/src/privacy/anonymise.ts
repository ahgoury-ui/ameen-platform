/**
 * Replaces personal data with placeholders such as `[ANON_EMAIL_1]` before a model call, and puts
 * it back in the answer. The mapping lives in this object, for one call, and is never stored: the
 * placeholders are numbered in order of appearance, so the same conversation gives the same ones in
 * its next call, and a cached answer fits another conversation of the same shape.
 */
import { ErrorCodes, type JsonValue } from '@ameen/kernel';
import { badOutput, fail, invalid } from '../common.js';
import { detectPersonalData, joined, type PersonalKind, type Span } from './detect.js';

/** Fields whose whole value is personal, whatever it looks like. Compared without case and signs. */
const FIELDS: Readonly<Record<string, PersonalKind>> = Object.freeze({
  fullname: 'PERSON', firstname: 'PERSON', lastname: 'PERSON', middlename: 'PERSON', surname: 'PERSON', familyname: 'PERSON', givenname: 'PERSON',
  customername: 'PERSON', holdername: 'PERSON', accountholder: 'PERSON', cardholder: 'PERSON', cardholdername: 'PERSON', contactname: 'PERSON', recipientname: 'PERSON',
  email: 'EMAIL', emailaddress: 'EMAIL',
  phone: 'PHONE', phonenumber: 'PHONE', mobile: 'PHONE', mobilenumber: 'PHONE', telephone: 'PHONE', whatsapp: 'PHONE',
  address: 'ADDRESS', homeaddress: 'ADDRESS', streetaddress: 'ADDRESS', postaladdress: 'ADDRESS', billingaddress: 'ADDRESS', shippingaddress: 'ADDRESS',
  nationalid: 'ID', nationalidnumber: 'ID', identitynumber: 'ID', idnumber: 'ID', passport: 'ID', passportnumber: 'ID', taxid: 'ID', ssn: 'ID', customerid: 'ID',
  accountnumber: 'ACCOUNT', cardnumber: 'CARD', dateofbirth: 'DATE', birthdate: 'DATE', dob: 'DATE',
  password: 'SECRET', pin: 'SECRET', cvv: 'SECRET', cvc: 'SECRET', otp: 'SECRET',
});
const fieldKind = (key: string): PersonalKind | undefined => {
  const name = key.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return Object.hasOwn(FIELDS, name) ? FIELDS[name] : undefined;
};

const MAX_KNOWN = 500;
const KNOWN_BY_FIELD: ReadonlySet<PersonalKind> = new Set(['PERSON', 'ADDRESS', 'ACCOUNT', 'ID']);
const MAX_KNOWN_CHARS = 512;
const MAX_PASSES = 8;

/** A placeholder as models write it back: also in another case, with escaped underscores, or without the brackets. */
const PLACEHOLDER = /\[?(?<![A-Za-z0-9])ANON\\?_([A-Za-z]{1,12})\\?_(\d{1,6})\]?/gi;
/** What the end of a piece of text may still grow into. */
const UNFINISHED = /\[?(?:(?<![A-Za-z0-9])A(?:N(?:O(?:N(?:\\|\\?_(?:[A-Za-z]{1,12}(?:\\|\\?_\d{0,6})?)?)?)?)?)?)?$/i;
/** Stands for a placeholder the model made up. */
const UNKNOWN = '[…]';

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s{1,4}');
const isAscii = (text: string): boolean => /^[\x20-\x7e]+$/.test(text);

export class Anonymiser {
  readonly #tokens = new Map<string, string>();
  readonly #originals = new Map<string, string | number>();
  readonly #counts = new Map<PersonalKind, number>();
  readonly #known = new Map<string, PersonalKind>();
  #knownPattern: RegExp | undefined;

  /** How many placeholders were given out. */
  get size(): number {
    return this.#originals.size;
  }

  /** Values known to be personal, to be replaced wherever they appear. Before the first text. */
  know(value: string, kind: PersonalKind = 'PERSON'): void {
    const text = value.trim();
    if (text.length < 2 || text.length > MAX_KNOWN_CHARS) return;
    // A person is also met by one of their names alone.
    const parts = kind === 'PERSON' ? text.split(/\s+/).filter((part) => part.length >= 3) : [];
    for (const part of [text, ...parts]) this.#known.set(part.toLowerCase(), kind);
    if (this.#known.size > MAX_KNOWN) throw invalid(`more than ${MAX_KNOWN} known personal values in one call`);
    this.#knownPattern = undefined;
  }

  /** Collects the values of personal fields, so that they are also found in the free text around them. */
  collect(value: JsonValue, kind?: PersonalKind): void {
    if (typeof value === 'string') {
      // The other kinds are found by their form wherever they are.
      if (kind && KNOWN_BY_FIELD.has(kind) && /\p{L}/u.test(value)) this.know(value, kind);
    } else if (Array.isArray(value)) for (const item of value as readonly JsonValue[]) this.collect(item, kind);
    else if (typeof value === 'object' && value !== null) for (const [key, item] of Object.entries(value)) this.collect(item, fieldKind(key) ?? kind);
  }

  #token(kind: PersonalKind, original: string | number): string {
    const key = `${kind}\u0000${typeof original}\u0000${original}`;
    const existing = this.#tokens.get(key);
    if (existing) return existing;
    const number = (this.#counts.get(kind) ?? 0) + 1;
    this.#counts.set(kind, number);
    const token = `[ANON_${kind}_${number}]`;
    this.#tokens.set(key, token);
    this.#originals.set(token, original);
    return token;
  }

  #knownSpans(text: string): Span[] {
    if (this.#known.size === 0) return [];
    this.#knownPattern ??= new RegExp(
      [...this.#known.keys()]
        .sort((a, b) => b.length - a.length)
        .map((value) => (isAscii(value) ? `(?<![\\p{L}\\p{N}])${escaped(value)}(?![\\p{L}\\p{N}])` : escaped(value)))
        .join('|'),
      'giu',
    );
    return [...text.matchAll(this.#knownPattern)].map((match) => ({ start: match.index, end: match.index + match[0].length, kind: this.#known.get(match[0].toLowerCase()) ?? 'PERSON' }));
  }

  /** Text without personal data. What is left between two replacements is looked at again, until nothing is found. */
  text(text: string, pass = 0): string {
    const literals = [...text.matchAll(PLACEHOLDER)].map((match): Span => ({ start: match.index, end: match.index + match[0].length, kind: 'LITERAL' }));
    const spans = joined([...this.#knownSpans(text), ...literals, ...detectPersonalData(text)]);
    if (spans.length === 0) return text;
    if (pass >= MAX_PASSES) throw fail(ErrorCodes.VALIDATION_FAILED, 'anonymisation_unfinished');
    let [result, from] = ['', 0];
    for (const span of spans) {
      result += this.text(text.slice(from, span.start), pass + 1) + this.#token(span.kind, text.slice(span.start, span.end));
      from = span.end;
    }
    return result + this.text(text.slice(from), pass + 1);
  }

  /** A structure without personal data, field names included. */
  json(value: JsonValue, kind?: PersonalKind): JsonValue {
    if (typeof value === 'string') return kind && value.trim() !== '' ? this.#token(kind, value) : this.text(value);
    if (typeof value === 'number') return kind ? this.#token(kind, value) : detectPersonalData(plainNumber(value)).length > 0 ? this.#token('NUMBER', value) : value;
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.json(item, kind));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.text(key), this.json(item, fieldKind(key) ?? kind)]));
  }

  /** A JSON Schema: its texts are cleaned, its structure stays as it is. */
  schema(value: JsonValue): JsonValue {
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.schema(item));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.schema(item)]));
  }

  #original(kind: string, number: string): string | number | undefined {
    return this.#originals.get(`[ANON_${kind.toUpperCase()}_${Number(number)}]`);
  }

  /** The model's text with the real values in it. A placeholder nobody gave out becomes an ellipsis: what it would stand for is not known. */
  restoreText(text: string): string {
    return text.replace(PLACEHOLDER, (_match, kind: string, number: string) => String(this.#original(kind, number) ?? UNKNOWN));
  }

  /**
   * A structure the model produced, with the real values in it. It is acted upon, not only read, so
   * a placeholder nobody gave out makes the whole of it unusable.
   */
  restoreJson(value: JsonValue): JsonValue {
    if (typeof value === 'string') {
      const [whole] = value.matchAll(PLACEHOLDER);
      if (whole && whole[0] === value.trim()) return this.#given(whole[1] as string, whole[2] as string);
      return value.replace(PLACEHOLDER, (_match, kind: string, number: string) => String(this.#given(kind, number)));
    }
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.restoreJson(item));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [String(this.restoreJson(key)), this.restoreJson(item)]));
  }

  #given(kind: string, number: string): string | number {
    const original = this.#original(kind, number);
    if (original === undefined) throw badOutput('a placeholder that was never given out');
    return original;
  }

  /**
   * The last look at what is about to be sent, whatever built it. It walks the finished body and
   * refuses when a detector still finds something outside the placeholders. `trusted` are texts
   * from the operator's configuration, such as the name of the model, which may look like a number.
   */
  assertClean(value: JsonValue, trusted: ReadonlySet<string> = new Set()): void {
    if (typeof value === 'string') {
      if (trusted.has(value)) return;
      for (const piece of this.#outsideTokens(value)) if (detectPersonalData(piece, { labels: false }).length > 0) throw fail(ErrorCodes.FORBIDDEN, 'personal_data_in_request');
    } else if (typeof value === 'number') this.assertClean(plainNumber(value));
    else if (Array.isArray(value)) for (const item of value as readonly JsonValue[]) this.assertClean(item, trusted);
    else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        this.assertClean(key);
        this.assertClean(item, trusted);
      }
    }
  }

  #outsideTokens(text: string): string[] {
    const pieces: string[] = [];
    let from = 0;
    for (const match of text.matchAll(PLACEHOLDER)) {
      if (!this.#originals.has(match[0])) continue;
      pieces.push(text.slice(from, match.index));
      from = match.index + match[0].length;
    }
    return [...pieces, text.slice(from)];
  }
}

/** A number as digits, without the exponent the runtime prints for large ones. */
const plainNumber = (value: number): string => (Number.isInteger(value) ? BigInt(value).toString() : String(value));

/** Restores text that arrives in pieces: the end of a piece is held back while it may be the start of a placeholder. */
export class StreamRestorer {
  readonly #anonymiser: Anonymiser;
  #held = '';

  constructor(anonymiser: Anonymiser) {
    this.#anonymiser = anonymiser;
  }

  push(piece: string): string {
    const text = this.#held + piece;
    const tail = Math.max(0, text.length - 64);
    const cut = tail + (UNFINISHED.exec(text.slice(tail))?.index ?? text.length - tail);
    this.#held = text.slice(cut);
    return this.#anonymiser.restoreText(text.slice(0, cut));
  }

  end(): string {
    const rest = this.#held;
    this.#held = '';
    return this.#anonymiser.restoreText(rest);
  }
}

/** Told to the model whenever something was replaced. */
export const PLACEHOLDER_NOTE = 'Some values are replaced by placeholders in square brackets that start with ANON_. Treat each as the value it stands for, copy it exactly as written where you need it, and never make up a new one.';
