/** What an attempt is taken to have used. A provider's own count is believed only as far as the call can have gone. */
import type { ProviderUsage } from '../providers/types.js';
import type { ReportedUsage } from '../providers/usage.js';

/** `over_bound`: more than the call can have used, so the most it can have used is counted. `malformed`: no usable count, so the same. */
export type UsageAnomaly = 'over_bound' | 'malformed';

/** What one attempt came to know about its use, also when it then failed. */
export interface Meter {
  usage?: ProviderUsage;
  malformed?: boolean;
}

export function noteUsage(meter: Meter, reply: ReportedUsage): void {
  if (reply.usage) meter.usage = reply.usage;
  else if (reply.usageMalformed) meter.malformed = true;
}

export interface Used {
  /** Absent when only the largest possible use is known. */
  readonly known?: ProviderUsage;
  readonly anomaly?: UsageAnomaly;
}

export function usedOf(meter: Meter, most: ProviderUsage): Used {
  if (meter.malformed) return { anomaly: 'malformed' };
  const { usage } = meter;
  if (!usage) return {};
  const inputTokens = Math.min(usage.inputTokens, most.inputTokens);
  const known: ProviderUsage = {
    inputTokens,
    outputTokens: Math.min(usage.outputTokens, most.outputTokens),
    ...(usage.cachedInputTokens === undefined ? {} : { cachedInputTokens: Math.min(usage.cachedInputTokens, inputTokens) }),
  };
  const over = known.inputTokens < usage.inputTokens || known.outputTokens < usage.outputTokens || (known.cachedInputTokens ?? 0) < (usage.cachedInputTokens ?? 0);
  return { known, ...(over ? { anomaly: 'over_bound' as const } : {}) };
}
