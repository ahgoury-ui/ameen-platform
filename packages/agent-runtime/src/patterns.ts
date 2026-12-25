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

/**
 * One text of a message, and what each pattern found in it. A matcher exists only after every
 * pattern of the tenant's packs was run on its text, in groups, with other work let in between:
 * asking it is reading a result. A pattern it was not prepared for is a mistake of the engine and
 * throws, so no path can run patterns without giving way.
 */
export interface Matcher {
  /** The text as it is matched: cut. */
  readonly text: string;
  exec(pattern: string): RegExpExecArray | null;
  test(pattern: string): boolean;
}

/** Runs the patterns on the text and gives the matcher that holds what they found. */
export async function prepareMatcher(text: string, patterns: Iterable<string>, giveWay: GiveWay = giveWayNow): Promise<Matcher> {
  const subject = cut(text, PATTERN_TEXT_CHARS);
  const found = new Map<string, RegExpExecArray | null>();
  let ran = 0;
  for (const pattern of patterns) {
    if (found.has(pattern)) continue;
    counters.executed += 1;
    found.set(pattern, compile(pattern)?.exec(subject) ?? null);
    ran += 1;
    if (ran % GROUP === 0) await giveWay();
  }
  const exec = (pattern: string): RegExpExecArray | null => {
    const known = found.get(pattern);
    if (known === undefined) throw new Error('runtime: a pattern was asked for that the text was not prepared for');
    return known;
  };
  return { text: subject, exec, test: (pattern) => exec(pattern) !== null };
}

/**
 * The texts of one message. A message is matched as one text; the parts of a message that holds
 * several requests are pieces of that text, and all texts together stay within the 2,000
 * characters the budget was counted for. What does not fit is not matched: `undefined`.
 */
export interface MessageTexts {
  readonly whole: Matcher;
  part(text: string): Promise<Matcher | undefined>;
}

export async function openTexts(text: string, patterns: readonly string[], giveWay: GiveWay = giveWayNow): Promise<MessageTexts> {
  const whole = await prepareMatcher(text, patterns, giveWay);
  let left = PATTERN_TEXT_CHARS - whole.text.length;
  const parts = new Map<string, Matcher>();
  return {
    whole,
    async part(piece) {
      const known = piece === whole.text ? whole : parts.get(piece);
      if (known) return known;
      if (piece.length > left) return undefined;
      left -= piece.length;
      const made = await prepareMatcher(piece, patterns, giveWay);
      parts.set(piece, made);
      return made;
    },
  };
}
