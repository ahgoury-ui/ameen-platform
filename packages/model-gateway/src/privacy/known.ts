/**
 * Finds a set of known values in a text, all of them in one pass, however many there are
 * (Aho–Corasick). Values and text are folded alike first, so case, accents, the kind of apostrophe
 * and the width of a space make no difference. A value in Latin letters or digits is found only as
 * whole words; in other scripts also inside a word, where articles and endings are attached.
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

/** Gives the characters one by one, with the edges of words, and every stretch of white space as one space. */
function walk(folded: string, emit: (code: number, at: number) => void): void {
  const text = lowered(folded);
  let [inWord, inSpace] = [false, false];
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    const word = isWord(code);
    if (word !== inWord) emit(word ? WORD_BEGINS : WORD_ENDS, at);
    inWord = word;
    const space = code === 32 || (code >= 9 && code <= 13);
    if (!space) emit(code, at);
    else if (!inSpace) emit(SPACE, at);
    inSpace = space;
  }
  if (inWord) emit(WORD_ENDS, text.length);
}

const isBounded = (char: string | undefined): boolean => char !== undefined && /[\p{Script=Latin}\d]/u.test(char);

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
    if (text === '' || this.#seen.has(text)) return;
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

  /** Everywhere one of the values stands. Finds can overlap. */
  spans(text: string): Span[] {
    return this.#seen.size === 0 ? [] : readings(text).flatMap((reading) => this.#inFolded(reading));
  }

  #inFolded(folded: Folded): Span[] {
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
    });
    return found;
  }
}
