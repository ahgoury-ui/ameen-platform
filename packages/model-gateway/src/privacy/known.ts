/**
 * Finds a set of known values in a text, all of them in one pass, however many there are
 * (Aho–Corasick). Values and text are folded alike first, so case, accents, the kind of apostrophe
 * and the width of a space make no difference. A value is found only as whole words, except in
 * scripts that put no space between words.
 */
import { ErrorCodes } from '@ameen/kernel';
import { fail } from '../common.js';
import type { PersonalKind, Span } from './detect.js';
import { fold, readings, type Folded } from './fold.js';

export const MAX_KNOWN_VALUES = 20_000;
export const MAX_KNOWN_CHARS = 400_000;

/** Stand for the beginning and the end of a word. No text has them after folding that could matter. */
const [WORD_BEGINS, WORD_ENDS, SPACE] = [1, 2, 32];
const wordCodes = new Map<number, boolean>();

function isWord(code: number): boolean {
  if (code < 128) return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
  if (code >= 0xd800 && code <= 0xdfff) return true;
  let known = wordCodes.get(code);
  if (known === undefined) wordCodes.set(code, (known = /[\p{L}\p{N}]/u.test(String.fromCharCode(code))));
  return known;
}

/** In lower case, with every character still in its place. */
function lowered(text: string): string {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : text.replace(/[^\x00-\x7f]/g, (char) => (char.toLowerCase().length === 1 ? char.toLowerCase() : char));
}

/** Arabic words that are written together with the next one: "and", "so", "with", "to", "like". One of them, or two. */
const JOINED_WORDS = [/^$/, /^[وفبلك]$/, /^[وف][بلك]$/];
const LONGEST_JOINED = JOINED_WORDS.length - 1;
const HAS_ARABIC = /\p{Script=Arabic}/u;

/**
 * Gives the characters one by one, with the edges of words, and every stretch of white space as one
 * space. With `joined`, a word begins after that many letters of a joined word, where it has one.
 */
function walk(folded: string, emit: (code: number, at: number) => void, joined = 0): void {
  const text = lowered(folded);
  let [inWord, inSpace, begins] = [false, false, 0];
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    const word = isWord(code);
    if (word && !inWord) begins = joined > 0 && JOINED_WORDS[joined]?.test(text.slice(at, at + joined)) ? at + joined : at;
    if (!word && inWord) emit(WORD_ENDS, at);
    if (word && at === begins) emit(WORD_BEGINS, at);
    inWord = word;
    const space = code === 32 || (code >= 9 && code <= 13);
    if (!space) emit(code, at);
    else if (!inSpace) emit(SPACE, at);
    inSpace = space;
  }
  if (inWord) emit(WORD_ENDS, text.length);
}

/** Scripts without spaces between words, or, as Korean, with endings written on them. */
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
const isBounded = (char: string | undefined): boolean => char !== undefined && !UNSPACED.test(char);

export class KnownValues {
  /** For each node: its only child, or -1 for none and -2 when `#more` has them. */
  readonly #code: number[] = [-1];
  readonly #next: number[] = [0];
  readonly #more = new Map<number, Map<number, number>>();
  readonly #parent: number[] = [0];
  readonly #entered: number[] = [0];
  readonly #depth: number[] = [0];
  /** The length of the longest value that ends at a node, and what it is. */
  readonly #length: number[] = [0];
  readonly #kind: (PersonalKind | undefined)[] = [undefined];
  #fail: Int32Array | undefined;
  readonly #seen = new Set<string>();
  #chars = 0;
  #arabic = false;

  get size(): number {
    return this.#seen.size;
  }

  #child(node: number, code: number): number {
    const only = this.#code[node] as number;
    if (only === code) return this.#next[node] as number;
    return only === -2 ? (this.#more.get(node)?.get(code) ?? 0) : 0;
  }

  #grow(node: number, code: number): number {
    const existing = this.#child(node, code);
    if (existing > 0) return existing;
    const made = this.#code.length;
    this.#code.push(-1);
    this.#next.push(0);
    this.#parent.push(node);
    this.#entered.push(code);
    this.#depth.push((this.#depth[node] as number) + 1);
    this.#length.push(0);
    this.#kind.push(undefined);
    if (this.#code[node] === -1) [this.#code[node], this.#next[node]] = [code, made];
    else if (this.#code[node] === -2) this.#more.get(node)?.set(code, made);
    else {
      this.#more.set(node, new Map([[this.#code[node] as number, this.#next[node] as number], [code, made]]));
      this.#code[node] = -2;
    }
    return made;
  }

  add(value: string, kind: PersonalKind): void {
    const text = fold(value).text.trim();
    // One letter is part of too much else.
    if ([...text].length < 2 || this.#seen.has(text)) return;
    this.#arabic ||= HAS_ARABIC.test(text);
    this.#seen.add(text);
    this.#chars += text.length;
    if (this.#seen.size > MAX_KNOWN_VALUES || this.#chars > MAX_KNOWN_CHARS) throw fail(ErrorCodes.VALIDATION_FAILED, 'too_many_personal_values', { values: MAX_KNOWN_VALUES, characters: MAX_KNOWN_CHARS });
    const codes: number[] = [];
    walk(text, (code) => codes.push(code));
    const chars = [...text];
    if (codes[0] === WORD_BEGINS && !isBounded(chars[0])) codes.shift();
    if (codes.at(-1) === WORD_ENDS && !isBounded(chars.at(-1))) codes.pop();
    let node = 0;
    for (const code of codes) node = this.#grow(node, code);
    this.#length[node] = codes.length;
    this.#kind[node] ??= kind;
    this.#fail = undefined;
  }

  /** For each node, the longest other beginning of a value that ends the same way. */
  #links(): Int32Array {
    const links = new Int32Array(this.#code.length);
    // A node's link is shorter than the node, so the nodes are done by their depth.
    const order = Array.from(this.#code.keys()).sort((a, b) => (this.#depth[a] as number) - (this.#depth[b] as number));
    for (const node of order) {
      const parent = this.#parent[node] as number;
      if (node === 0 || parent === 0) continue;
      links[node] = this.#step(links, links[parent] as number, this.#entered[node] as number);
      if (this.#length[node] === 0) [this.#length[node], this.#kind[node]] = [this.#length[links[node] as number] as number, this.#kind[links[node] as number]];
    }
    return links;
  }

  #step(links: Int32Array, from: number, code: number): number {
    for (let node = from; ; node = links[node] as number) {
      const next = this.#child(node, code);
      if (next > 0 || node === 0) return next;
    }
  }

  /**
   * Everywhere one of the values stands. Finds can overlap. With `joined`, an Arabic value is also
   * found after "and", "to" and the like, which are written as one word with it.
   */
  spans(text: string, joined = false): Span[] {
    if (this.#seen.size === 0) return [];
    const longest = joined && this.#arabic && HAS_ARABIC.test(text) ? LONGEST_JOINED : 0;
    return readings(text).flatMap((reading) => Array.from({ length: longest + 1 }, (_, letters) => this.#inFolded(reading, letters)).flat());
  }

  #inFolded(folded: Folded, joined: number): Span[] {
    const links = (this.#fail ??= this.#links());
    const places: number[] = [];
    const found: Span[] = [];
    let node = 0;
    walk(folded.text, (code, at) => {
      places.push(at);
      node = this.#step(links, node, code);
      const length = this.#length[node] as number;
      if (length === 0) return;
      const start = places[places.length - length] as number;
      found.push({ start: folded.origin(start), end: folded.end(code === WORD_ENDS ? at : at + 1), kind: this.#kind[node] as PersonalKind });
    }, joined);
    return found;
  }
}
