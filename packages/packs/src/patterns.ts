/**
 * Regular expressions that come from a pack or a tenant's overlay. They are run on what customers
 * write, in a process that serves other tenants as well, so only forms whose running time stays
 * small are taken: no back references, no look-around, at most one unbounded repetition, no
 * repetition of a group that can match in more than one way, and a limit on the number of ways the
 * whole can be tried from one place. Decision 0033.
 */
import type { Issues, Schema } from './schema.js';

const MAX_CHARS = 200;
const MAX_REPEAT = 100;
/** In how many ways a pattern may be tried from one place of the text. */
const MAX_WAYS = 4096;
/** The same for a pattern that also holds an unbounded repetition. */
const MAX_WAYS_UNBOUNDED = 64;
const QUANTIFIER = /^(?:[*+?]|\{(\d+)(,?)(\d*)\})\??/;

class Refused extends Error {}

/** Counts the ways in which a pattern can be tried. Reads only what `patternProblem` lets through. */
class Counter {
  readonly #source: string;
  #at = 0;
  unbounded = 0;

  constructor(source: string) {
    this.#source = source;
  }

  /** Alternatives up to the end or the closing bracket: their ways add up. */
  choice(): number {
    let ways = this.#sequence();
    while (this.#source[this.#at] === '|') {
      this.#at += 1;
      ways += this.#sequence();
    }
    return ways;
  }

  /** One thing after the other: their ways multiply. */
  #sequence(): number {
    let ways = 1;
    while (this.#at < this.#source.length && this.#source[this.#at] !== '|' && this.#source[this.#at] !== ')') {
      const atom = this.#atom();
      ways *= this.#repeated(atom);
    }
    return ways;
  }

  #atom(): number {
    const char = this.#source[this.#at];
    this.#at += char === '\\' ? 2 : 1;
    if (char === '[') {
      while (this.#at < this.#source.length && this.#source[this.#at] !== ']') this.#at += this.#source[this.#at] === '\\' ? 2 : 1;
      this.#at += 1;
    }
    if (char !== '(') return 1;
    if (this.#source.startsWith('?:', this.#at)) this.#at += 2;
    const ways = this.choice();
    this.#at += 1;
    return ways;
  }

  #repeated(atom: number): number {
    const found = QUANTIFIER.exec(this.#source.slice(this.#at));
    if (!found) return atom;
    const [whole, least, comma, most] = found;
    this.#at += whole.length;
    if (whole.startsWith('?')) return atom + 1;
    const min = Number(least ?? 0);
    const max = least === undefined || (comma === ',' && most === '') ? Infinity : comma === ',' ? Number(most) : min;
    if (atom > 1) throw new Refused('may not repeat a group that can match in more than one way');
    if (max === Infinity) {
      this.unbounded += 1;
      return 1;
    }
    if (max > MAX_REPEAT) throw new Refused(`may not repeat more than ${MAX_REPEAT} times`);
    return max - min + 1;
  }
}

/** Why a pattern is not taken, or `undefined`. */
export function patternProblem(source: unknown): string | undefined {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_CHARS) return `must be a pattern of 1 to ${MAX_CHARS} characters`;
  try {
    new RegExp(source, 'iu');
  } catch {
    return 'is not a regular expression';
  }
  if (/\(\?(?!:)/.test(source)) return 'may use only plain groups and (?: ) groups';
  if (/\\(?:[1-9]|k)/.test(source)) return 'may not refer back to a group';
  const counter = new Counter(source);
  try {
    const ways = counter.choice();
    if (counter.unbounded > 1) return 'may hold one unbounded repetition only; use a bounded one such as .{0,40}';
    if (ways > (counter.unbounded === 1 ? MAX_WAYS_UNBOUNDED : MAX_WAYS)) return 'can be tried in too many ways; split it';
  } catch (error) {
    if (error instanceof Refused) return error.message;
    throw error;
  }
  return undefined;
}

export const pattern: Schema<string> = {
  check(value: unknown, path: string, issues: Issues): void {
    const problem = patternProblem(value);
    if (problem) issues.add(path, problem);
  },
};
