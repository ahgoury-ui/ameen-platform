/**
 * The placeholders of one call and what each stands for. The mapping lives in this object and is
 * never stored: placeholders are numbered in order of appearance, so the same conversation gives
 * the same ones in its next call, and a cached answer fits another conversation of the same shape.
 */
import type { JsonValue } from '@ameen/kernel';
import { badOutput, capped, utf8Length } from '../common.js';
import type { PersonalKind } from './detect.js';

/** A placeholder as models write it back: also in another case, with escaped underscores, or without the brackets. */
export const PLACEHOLDER = /\[?(?<![A-Za-z0-9])ANON\\?_([A-Za-z]{1,12})\\?_(\d{1,6})\]?/gi;
/** What the end of a piece of text may still grow into. */
const UNFINISHED = /\[?(?:(?<![A-Za-z0-9])A(?:N(?:O(?:N(?:\\|\\?_(?:[A-Za-z]{1,12}(?:\\|\\?_\d{0,6})?)?)?)?)?)?)?$/i;
/** Stands for a placeholder the model made up. */
const UNKNOWN = '[…]';

/** How much restored data one answer may still hold, in bytes of UTF-8. */
export interface Room {
  left: number;
}

export class Placeholders {
  readonly #tokens = new Map<string, string>();
  readonly #originals = new Map<string, string | number>();
  readonly #counts = new Map<PersonalKind, number>();

  /** How many placeholders were given out. */
  get size(): number {
    return this.#originals.size;
  }

  token(kind: PersonalKind, original: string | number): string {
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

  #original(kind: string, number: string): string | number | undefined {
    return this.#originals.get(`[ANON_${kind.toUpperCase()}_${Number(number)}]`);
  }

  /** The parts of a text that no placeholder of this call covers. */
  outside(text: string): string[] {
    const pieces: string[] = [];
    let from = 0;
    for (const match of text.matchAll(PLACEHOLDER)) {
      if (this.#original(match[1] as string, match[2] as string) === undefined) continue;
      pieces.push(text.slice(from, match.index));
      from = match.index + match[0].length;
    }
    return [...pieces, text.slice(from)];
  }

  /**
   * The model's text with the real values in it, at most `maxBytes` of it: a short answer can name
   * a long value many times, so the size is kept while it grows. A placeholder nobody gave out
   * becomes an ellipsis, because what it would stand for is not known.
   */
  restoreText(text: string, maxBytes: number): readonly [text: string, cut: boolean] {
    const parts: string[] = [];
    let [from, room] = [0, maxBytes];
    const add = (piece: string): boolean => {
      const [part, cut] = capped(piece, room);
      parts.push(part);
      room -= utf8Length(part);
      return cut;
    };
    for (const match of text.matchAll(PLACEHOLDER)) {
      const original = String(this.#original(match[1] as string, match[2] as string) ?? UNKNOWN);
      if (add(text.slice(from, match.index)) || add(original)) return [parts.join(''), true];
      from = match.index + match[0].length;
    }
    const cut = add(text.slice(from));
    return [parts.join(''), cut];
  }

  /**
   * A structure the model produced, with the real values in it. It is acted upon, not only read, so
   * a placeholder nobody gave out, or more data than there is room for, makes the whole of it unusable.
   */
  restoreJson(value: JsonValue, room: Room): JsonValue {
    if (typeof value === 'string') return this.#restoreString(value, room);
    if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => this.restoreJson(item, room));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [String(this.#restoreString(key, room)), this.restoreJson(item, room)]));
  }

  #restoreString(value: string, room: Room): string | number {
    const matches = [...value.matchAll(PLACEHOLDER)];
    for (const [, kind, number] of matches) if (this.#original(kind as string, number as string) === undefined) throw badOutput('a placeholder that was never given out');
    const [first] = matches;
    const whole = first && first[0] === value.trim() ? this.#original(first[1] as string, first[2] as string) : undefined;
    if (typeof whole === 'number') return whole;
    const [text, cut] = whole === undefined ? this.restoreText(value, room.left) : capped(whole, room.left);
    if (cut) throw badOutput('the answer is too large');
    room.left -= utf8Length(text);
    return text;
  }
}

/** Restores text that arrives in pieces: the end of a piece is held back while it may be the start of a placeholder. */
export class StreamRestorer {
  readonly #placeholders: Placeholders;
  #held = '';

  constructor(placeholders: Placeholders) {
    this.#placeholders = placeholders;
  }

  push(piece: string, maxBytes: number): readonly [text: string, cut: boolean] {
    const text = this.#held + piece;
    const tail = Math.max(0, text.length - 64);
    const at = tail + (UNFINISHED.exec(text.slice(tail))?.index ?? text.length - tail);
    this.#held = text.slice(at);
    return this.#placeholders.restoreText(text.slice(0, at), maxBytes);
  }

  end(maxBytes: number): readonly [text: string, cut: boolean] {
    const rest = this.#held;
    this.#held = '';
    return this.#placeholders.restoreText(rest, maxBytes);
  }
}

/** Told to the model whenever something was replaced. */
export const PLACEHOLDER_NOTE = 'Some values are replaced by placeholders in square brackets that start with ANON_. Treat each as the value it stands for, copy it exactly as written where you need it, and never make up a new one.';
