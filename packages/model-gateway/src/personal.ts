/**
 * The records of calls to models as a register and a retention schedule see them. A record names
 * the turn it was made for, no person and no text: the runtime says which turns are whose.
 */
import type { DataSubjectSource, JsonObject, RetentionTarget, TenantScope } from '@ameen/kernel';
import type { UsageLedger } from './usage.js';

const PAGE = 500;

export function usageSource(usage: Pick<UsageLedger, 'read'>, turnsOf: (scope: TenantScope, subjectId: string) => Promise<readonly string[]>): DataSubjectSource {
  return {
    name: 'model-usage',
    retainedBecause: 'the counts and costs of calls to models are the basis of the bills; they hold no text and name no person, and the retention rule for usage removes them',
    async collect(scope, subjectId) {
      const turns = new Set<string | undefined>(await turnsOf(scope, subjectId));
      const found: JsonObject[] = [];
      if (turns.size === 0) return found;
      let after = 0;
      for (;;) {
        const page = await usage.read(scope, { afterSequence: after, limit: PAGE });
        const last = page.at(-1);
        if (!last) return found;
        for (const { trace, at, task, provider, model, inputTokens, outputTokens } of page) if (turns.has(trace['turnId'])) found.push({ turnId: trace['turnId'] as string, at, task, provider, model, inputTokens, outputTokens });
        after = last.sequence;
      }
    },
  };
}

export const usageTarget = (usage: Pick<UsageLedger, 'purge'>): RetentionTarget => ({ name: 'usage', purge: (scope, before) => usage.purge(scope, before) });
