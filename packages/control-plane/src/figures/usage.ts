/** What models were used for, by the day: tokens and cost for each model and each kind of channel. */
import type { JsonObject, TenantScope } from '@ameen/kernel';
import { addAmounts, type StoredUsage, type UsageLedger } from '@ameen/model-gateway';
import type { Source } from './fold.js';

/** Of one model over one kind of channel, on one day or on several. */
export interface UsageRow {
  readonly provider: string;
  readonly model: string;
  /** `not_known` for what was recorded without one, such as the making of vectors for documents. */
  readonly channel: string;
  /** Empty for a model without a price. */
  readonly currency: string;
  readonly calls: number;
  readonly failed: number;
  readonly cached: number;
  /** Calls that another model had failed before. */
  readonly fallback: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Of the tokens, those no provider counted: the most the call could have used. */
  readonly estimatedTokens: number;
  /** Exact decimal text. */
  readonly cost: string;
}
export type UsageDay = { readonly rows: readonly UsageRow[] } & JsonObject;

export const NOT_KNOWN = 'not_known';
export const OTHER = 'other';
/** More kinds of rows than these on one day are added up as `other`, so that a day stays a small document. */
const MOST_ROWS = 200;

const keyOf = ({ provider, model, channel, currency }: UsageRow): string => JSON.stringify([provider, model, channel, currency]);
const NUMBERS = ['calls', 'failed', 'cached', 'fallback', 'inputTokens', 'outputTokens', 'estimatedTokens'] as const;

/** Adds rows of the same model, channel and currency together. */
export function sumRows(rows: readonly UsageRow[], most = MOST_ROWS): readonly UsageRow[] {
  const sums = new Map<string, UsageRow>();
  for (const row of rows) {
    const own = sums.has(keyOf(row)) || sums.size < most ? row : { ...row, provider: OTHER, model: OTHER, channel: OTHER };
    const before = sums.get(keyOf(own));
    sums.set(keyOf(own), before === undefined ? own : { ...before, cost: addAmounts(before.cost, own.cost), ...Object.fromEntries(NUMBERS.map((name) => [name, before[name] + own[name]])) });
  }
  return [...sums.values()];
}

function rowOf({ provider, model, trace, currency, outcome, cached, fallbackDepth, inputTokens, outputTokens, estimated, cost }: StoredUsage): UsageRow {
  return {
    provider, model, channel: trace?.['channel'] ?? NOT_KNOWN, currency: currency ?? '', calls: 1, failed: outcome === 'served' ? 0 : 1, cached: cached ? 1 : 0, fallback: fallbackDepth > 0 ? 1 : 0,
    inputTokens, outputTokens, estimatedTokens: estimated ? inputTokens + outputTokens : 0, cost: cost ?? '0',
  };
}

export function usageSource(usage: Pick<UsageLedger, 'read'>, lastOf: (scope: TenantScope) => Promise<number>): Source<StoredUsage, UsageDay> {
  return {
    kind: 'usage',
    async page(scope, after, limit) {
      const last = await lastOf(scope);
      const records = last <= after ? [] : await usage.read(scope, { afterSequence: after, limit });
      return { records, next: records.at(-1)?.sequence ?? after, last };
    },
    add: (day, records) => ({ rows: sumRows([...(day?.rows ?? []), ...records.map(rowOf)]) }) as unknown as UsageDay,
  };
}
