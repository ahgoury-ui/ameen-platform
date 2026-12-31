/** What cases hold about a person, as they are given it, and how long: with the notes of staff and without who of them it was. */
import { ErrorCodes, PlatformError, type DataSubjectSource, type JsonObject, type RetentionTarget } from '@ameen/kernel';
import type { CaseStore } from './store.js';
import type { CaseState } from './types.js';

function shown({ id, opening, phase, queue, title, reasons, level, lines, notes, endedAt, end, worded, emptied }: CaseState): JsonObject {
  return JSON.parse(JSON.stringify({
    kind: 'case', caseId: id, queue, title, state: phase, reasons, openedAt: opening.at, signedIn: level, locale: opening.locale, ...(endedAt === '' ? {} : { endedAt }), ...(end === undefined ? {} : { end }),
    lines: lines.map(({ from, text, at, level: signedIn, deeds }) => ({ from, text, at, signedIn, ...(deeds ? { deeds } : {}) })),
    // That somebody wrote a note, and what: who it was is about them.
    notes: notes.map(({ text, at }) => ({ text, at })), ...(worded ? { summaryByMachine: worded.text } : {}), ...(emptied ? { textRemoved: true } : {}),
  })) as JsonObject;
}

/** The cases in front of what else the conversations hold: a turn that adds to one finds it gone, and one that would open another finds that its person was erased. */
export function withCases(source: DataSubjectSource, cases: Pick<CaseStore, 'allOf' | 'erase'>): DataSubjectSource {
  return {
    ...source,
    collect: async (scope, subjectId) => [...(await cases.allOf(scope, subjectId)).map(shown), ...((await source.collect(scope, subjectId)) as JsonObject[])],
    erase: async (scope, subjectId) => (await cases.erase(scope, subjectId)) + ((await source.erase?.(scope, subjectId)) ?? 0),
  };
}

export function casesTarget(cases: Pick<CaseStore, 'purge'>): RetentionTarget {
  return {
    name: 'cases',
    async purge(scope, before) {
      const limit = Date.parse(before);
      if (!Number.isFinite(limit)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: the time is not usable');
      return cases.purge(scope, new Date(limit).toISOString());
    },
  };
}
