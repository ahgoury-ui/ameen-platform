/** Token counts as providers report them. A count that is no count makes the whole report unusable: half of one would be cheaper than the call was. */
import type { ProviderUsage } from './types.js';

export interface ReportedUsage {
  readonly usage?: ProviderUsage;
  /** There was a report, and it cannot be right. */
  readonly usageMalformed?: true;
}

const isAbsent = (value: unknown): boolean => value === undefined || value === null;
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const sum = (counts: readonly unknown[]): number => Math.min(Number.MAX_SAFE_INTEGER, counts.filter(isCount).reduce((total, count) => total + count, 0));

/**
 * `input` and `output` are added up; the first of each has to be there, the others count when they
 * are. An empty report is none.
 */
export function reported(input: readonly unknown[], output: readonly unknown[], cached: unknown): ReportedUsage {
  const all = [...input, ...output, cached];
  if (all.every(isAbsent)) return {};
  if (!all.every((value) => isAbsent(value) || isCount(value)) || isAbsent(input[0]) || (output.length > 0 && isAbsent(output[0]))) return { usageMalformed: true };
  return { usage: { inputTokens: sum(input), outputTokens: sum(output), ...(isCount(cached) && cached > 0 ? { cachedInputTokens: cached } : {}) } };
}
