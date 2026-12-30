/**
 * What a verification found, in words, a line for each thing: the one wording of the offline
 * tool, of a restore and of a refused purge. A reader goes by `ok` and never by an empty list of
 * findings: more may be wrong than is listed one by one, and then the runs say what and where.
 */
import type { FindingRun } from './finding-runs.js';

/** As much of a verification, or of what stands in for one, as its wording needs. */
export interface Verdict {
  readonly ok: boolean;
  readonly findings: readonly { readonly code: string; readonly sequence?: number; readonly detail: string }[];
  readonly runs?: readonly FindingRun[];
}

/** The runs that hold findings which are not listed one by one; where nothing at all is listed and the ledger does not verify, that is said. */
export function runsSaid({ ok, findings, runs }: Verdict): string[] {
  const lines = (runs ?? []).filter((run) => run.unlisted > 0).map(({ code, from, through, count, unlisted, detail }) =>
    count === 1
      ? `${code} at record ${from}: 1 finding that is not listed one by one: ${detail}`
      : `${code} at records ${from} to ${through}: ${count} findings of one kind, ${unlisted} of them not listed one by one; the first: ${detail}`);
  return !ok && findings.length === 0 && lines.length === 0 ? ['more is wrong than is listed one by one'] : lines;
}

/** Everything that is wrong: the findings one by one, then the runs that hold more. Empty only when the ledger verifies. */
export function wrongIn(verdict: Verdict): string[] {
  return [...verdict.findings.map(({ code, sequence, detail }) => `${code}${sequence === undefined ? '' : ` at record ${sequence}`}: ${detail}`), ...runsSaid(verdict)];
}
