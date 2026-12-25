/**
 * Regular expressions that come from a pack or a tenant's overlay. They are run on what customers
 * write, in a process that serves other tenants as well, by an engine that tries one way after
 * the other. So for every pattern the most steps that engine can need is worked out beforehand,
 * from the pattern alone, and a pattern that can need too many is not taken. No shape is
 * special: a repetition inside a repetition, branches that overlap and repetitions side by side
 * are all counted for what they can cost. Decision 0033.
 */
import type { Issues, Schema } from './schema.js';

const MAX_CHARS = 200;
/** The longest text a pattern is counted for. Whoever matches a text cuts it to this. */
export const PATTERN_TEXT_CHARS = 2000;
/** The most steps one pattern may need from one place of the text. */
const MAX_COST = 12_500;
/** The same for all patterns of a pack together, with a tenant's own among them. */
export const MAX_TOTAL_COST = 200_000;
/** An escape whose braces belong to it and are no repetition: `\u{61}`, `\p{L}`. */
const BRACED = /^\\[upP]\{[^}]*\}/;
const QUANTIFIER = /^(?:[*+?]|\{(\d+)(,?)(\d*)\})\??/;

/** In how many ways something can match from one place, and how many steps it takes to try them all. */
interface Work {
  readonly ways: number;
  readonly steps: number;
}

const NOTHING: Work = { ways: 1, steps: 1 };
const either = (left: Work, right: Work): Work => ({ ways: left.ways + right.ways, steps: left.steps + right.steps });
/** What follows is tried again for each way of what comes before. */
const then = (left: Work, right: Work): Work => ({ ways: left.ways * right.ways, steps: left.steps + left.ways * right.steps });

/** `min` to `max` times: for each number of times, everything one more time could add. */
function times(work: Work, min: number, max: number): Work {
  let result: Work = { ways: 0, steps: 1 };
  let reached = 1;
  for (let count = 0; count <= max; count += 1) {
    result = { ways: result.ways + (count >= min ? reached : 0), steps: result.steps + (count < max ? reached * work.steps : 0) };
    reached *= work.ways;
    // Already far too much; the numbers would only grow out of what a number can hold.
    if (result.steps > MAX_COST * 1000) return { ways: Infinity, steps: Infinity };
  }
  return result;
}

/** Works out the cost of a pattern. Reads only what `patternProblem` lets through. */
class Reader {
  readonly #source: string;
  #at = 0;

  constructor(source: string) {
    this.#source = source;
  }

  /** Alternatives up to the end or the closing bracket. */
  choice(): Work {
    let work = this.#sequence();
    while (this.#source[this.#at] === '|') {
      this.#at += 1;
      work = either(work, this.#sequence());
    }
    return work;
  }

  #sequence(): Work {
    let work = NOTHING;
    while (this.#at < this.#source.length && this.#source[this.#at] !== '|' && this.#source[this.#at] !== ')') work = then(work, this.#repeated(this.#atom()));
    return work;
  }

  #atom(): Work {
    const char = this.#source[this.#at];
    this.#at += BRACED.exec(this.#source.slice(this.#at))?.[0].length ?? (char === '\\' ? 2 : 1);
    if (char === '[') {
      while (this.#at < this.#source.length && this.#source[this.#at] !== ']') this.#at += this.#source[this.#at] === '\\' ? 2 : 1;
      this.#at += 1;
    }
    if (char !== '(') return NOTHING;
    if (this.#source.startsWith('?:', this.#at)) this.#at += 2;
    const work = this.choice();
    this.#at += 1;
    return work;
  }

  #repeated(work: Work): Work {
    const found = QUANTIFIER.exec(this.#source.slice(this.#at));
    if (!found) return work;
    const [whole, least, comma, most] = found;
    this.#at += whole.length;
    if (least === undefined) return times(work, whole.startsWith('+') ? 1 : 0, whole.startsWith('?') ? 1 : PATTERN_TEXT_CHARS);
    const min = Number(least);
    return times(work, min, comma === '' ? min : most === '' ? Math.max(min, PATTERN_TEXT_CHARS) : Number(most));
  }
}

/** The most steps a pattern that was taken can need from one place of a text. */
export const patternCost = (source: string): number => new Reader(source).choice().steps;

/** Why a pattern is not taken, or `undefined`. */
export function patternProblem(source: unknown): string | undefined {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_CHARS) return `must be a pattern of 1 to ${MAX_CHARS} characters`;
  try {
    // With `u`, everything that is not written by the rules is an error and not a guess.
    new RegExp(source, 'iu');
  } catch {
    return 'is not a regular expression';
  }
  if (/\(\?(?!:)/.test(source)) return 'may use only plain groups and (?: ) groups';
  if (/\\(?:[1-9]|k)/.test(source)) return 'may not refer back to a group';
  if (patternCost(source) > MAX_COST) return 'can take too long: use a smaller repetition, such as .{0,40}, or split it';
  return undefined;
}

export const pattern: Schema<string> = {
  check(value: unknown, path: string, issues: Issues): void {
    const problem = patternProblem(value);
    if (problem) issues.add(path, problem);
  },
};
