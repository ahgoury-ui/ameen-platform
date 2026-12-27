/**
 * Regular expressions that come from a pack or a tenant's overlay. They are run on what customers
 * write, in a process that serves other tenants as well, by an engine that cannot be interrupted.
 * So the time a pattern can need on one message is worked out beforehand (`pattern-cost.ts`), and
 * there is a limit for one pattern, for the packs of a tenant and for what a tenant adds. Decision 0033.
 */
import { arabicPattern } from '@ameen/kernel';
import { patternCost } from './pattern-cost.js';
import type { Issues, Schema } from './schema.js';

const MAX_CHARS = 200;
const MS = 1_000_000;
/** The most time one pattern may need on one message, in nanoseconds of the machine the costs were measured on. */
export const MAX_PATTERN_COST = 5 * MS;
/** The same for the different patterns of all packs of a tenant together, as they were shipped. */
export const MAX_PACKS_COST = 160 * MS;
/** The same for the different patterns of one overlay. */
export const MAX_OVERLAY_COST = 6 * MS;

/** Why a pattern is not taken whatever stands beside it, or its cost. What takes time to look at comes last. */
export function judgePattern(source: unknown): string | number {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_CHARS) return `must be a pattern of 1 to ${MAX_CHARS} characters`;
  if (/\(\?(?!:)/.test(source)) return 'may use only plain groups and (?: ) groups';
  if (/\\(?:[1-9]|k)/.test(source)) return 'may not refer back to a group';
  // An Arabic pattern is run in another form, or in this one where it reads a value: the dearer counts.
  const prepared = arabicPattern(source) ?? source;
  const cost = prepared === source ? patternCost(source) : Math.max(patternCost(source), patternCost(prepared));
  if (!(cost <= MAX_PATTERN_COST)) return 'can take too long: begin with a word or with ^, use smaller repetitions, such as .{0,30} or \\d{1,9} in place of .* or \\d+, and at most two \\p{…}';
  try {
    // With `u`, everything that is not written by the rules is an error and not a guess.
    new RegExp(source, 'iu');
    if (prepared !== source) new RegExp(prepared, 'iu');
  } catch {
    return 'is not a regular expression';
  }
  return cost;
}

/** Why a pattern is not taken, or `undefined`. */
export function patternProblem(source: unknown): string | undefined {
  const judged = judgePattern(source);
  return typeof judged === 'string' ? judged : undefined;
}

export const pattern: Schema<string> = {
  check(value: unknown, path: string, issues: Issues): void {
    issues.patterns.take(value, path, issues);
  },
};
