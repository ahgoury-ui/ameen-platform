/** What runs hold about a person, as they are given it: how each was handled, and what they gave themselves. */
import type { DataSubjectSource, JsonObject, RetentionTarget } from '@ameen/kernel';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type { RunStore } from './store.js';
import type { RunRecord } from './types.js';

function shown({ id, flow, startedAt, endedAt, history, waitsFor, wait, values, sending, decisions, events, said, receipts, outcome, locale, level }: RunRecord): JsonObject {
  return JSON.parse(JSON.stringify({
    kind: 'workflow', runId: id, workflow: flow.id, title: flow.title, version: flow.packVersion, locale, signedIn: level, startedAt, ...(endedAt === '' ? {} : { endedAt }), steps: history, waitsFor, ...(wait ? { waitsUntil: new Date(wait.until).toISOString() } : {}),
    values, ...(sending ? { requested: { action: sending.action, arguments: sending.args, since: sending.since } } : {}),
    // That somebody decided, and what: who it was is about them.
    decisions: decisions.map(({ step, covers, accepted, at }) => ({ step, covers, accepted, at })), events, said, receipts, ...(outcome ? { outcome } : {}),
  })) as JsonObject;
}

/** The runs in front of what else the conversations hold: a turn that steps one finds it gone at its next write. */
export function withRuns(source: DataSubjectSource, runs: Pick<RunStore, 'allOf' | 'erase'>): DataSubjectSource {
  return {
    ...source,
    collect: async (scope, subjectId) => [...(await runs.allOf(scope, subjectId)).map(shown), ...((await source.collect(scope, subjectId)) as JsonObject[])],
    erase: async (scope, subjectId) => (await runs.erase(scope, subjectId)) + ((await source.erase?.(scope, subjectId)) ?? 0),
  };
}

export function workflowsTarget(runs: Pick<RunStore, 'purge'>): RetentionTarget {
  return {
    name: 'workflows',
    async purge(scope, before) {
      const limit = Date.parse(before);
      if (!Number.isFinite(limit)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: the time is not usable');
      return runs.purge(scope, new Date(limit).toISOString());
    },
  };
}
