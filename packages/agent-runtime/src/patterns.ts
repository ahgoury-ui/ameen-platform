/**
 * Runs the patterns of packs and tenants on what a customer wrote, in the way their time budget
 * was counted (decision 0033 of the packs): the text cut to 2,000 characters, the flags `iu`, one
 * `exec` for each different pattern and text, compiled patterns kept, and other work let in
 * between groups of patterns.
 */
import { cut } from './text.js';

/** The same number as `PATTERN_TEXT_CHARS` of the packs module; a test holds the two together. */
export const PATTERN_TEXT_CHARS = 2000;
/** How many patterns run before other work is let in. */
const GROUP = 48;
const MAX_COMPILED = 20_000;

const compiled = new Map<string, RegExp | null>();
const counters = { compiled: 0, executed: 0 };

/** For tests: how often a pattern was compiled and run in this process. */
export function patternCounters(): { readonly compiled: number; readonly executed: number } {
  return { ...counters };
}

function compile(source: string): RegExp | null {
  const known = compiled.get(source);
  if (known !== undefined) return known;
  let made: RegExp | null = null;
  try {
    made = new RegExp(source, 'iu');
  } catch {
    // The packs module refuses such a pattern; one that arrives anyway matches nothing.
  }
  counters.compiled += 1;
  if (compiled.size >= MAX_COMPILED) compiled.clear();
  compiled.set(source, made);
  return made;
}

export type GiveWay = () => Promise<void>;
export const giveWayNow: GiveWay = () => new Promise((resolve) => setImmediate(resolve));

/** One text of a message, and what each pattern found in it. */
export interface Matcher {
  /** The text as it is matched: cut. */
  readonly text: string;
  /** Runs these patterns now, in groups, so that asking for them later costs nothing. */
  prepare(patterns: Iterable<string>): Promise<void>;
  exec(pattern: string): RegExpExecArray | null;
  test(pattern: string): boolean;
}

export function createMatcher(text: string, giveWay: GiveWay = giveWayNow): Matcher {
  const subject = cut(text, PATTERN_TEXT_CHARS);
  const found = new Map<string, RegExpExecArray | null>();
  const exec = (pattern: string): RegExpExecArray | null => {
    const known = found.get(pattern);
    if (known !== undefined) return known;
    counters.executed += 1;
    const result = compile(pattern)?.exec(subject) ?? null;
    found.set(pattern, result);
    return result;
  };
  return {
    text: subject,
    async prepare(patterns) {
      let ran = 0;
      for (const pattern of patterns) {
        if (found.has(pattern)) continue;
        exec(pattern);
        ran += 1;
        if (ran % GROUP === 0) await giveWay();
      }
    },
    exec,
    test: (pattern) => exec(pattern) !== null,
  };
}

/**
 * The texts of one message. A message is matched as one text; the parts of a message that holds
 * several requests are pieces of that text, and all texts together stay within the 2,000
 * characters the budget was counted for. What does not fit is not matched: `undefined`.
 */
export interface MessageTexts {
  readonly whole: Matcher;
  part(text: string): Matcher | undefined;
}

export function createMessageTexts(text: string, giveWay: GiveWay = giveWayNow): MessageTexts {
  const whole = createMatcher(text, giveWay);
  let left = PATTERN_TEXT_CHARS - whole.text.length;
  const parts = new Map<string, Matcher>();
  return {
    whole,
    part(piece) {
      const known = piece === whole.text ? whole : parts.get(piece);
      if (known) return known;
      if (piece.length > left) return undefined;
      left -= piece.length;
      const made = createMatcher(piece, giveWay);
      parts.set(piece, made);
      return made;
    },
  };
}
