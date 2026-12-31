/**
 * What a person reads first: who wants what, what was done about it and what is open. It is a list
 * of facts from the lines a case was opened with, and nobody wrote it: not a model, and nothing is
 * concluded in it. An outcome nobody knows is one of its own and never among what was done.
 * Decision 0123.
 */
import { cut } from '../text.js';
import type { CaseReason, CaseState, Deed, Line } from './types.js';

const ASKED = 3;
const ASKED_CHARS = 300;
/** The mark of a press, which is no sentence of the customer. */
const PRESS = 'press';

export interface CaseSummary {
  readonly why: CaseReason;
  /** The customer's own last messages before the case, cut. */
  readonly asked: readonly string[];
  readonly done: readonly Deed[];
  readonly refused: readonly Deed[];
  readonly failed: readonly Deed[];
  /** Whether it was carried out is known by nobody. */
  readonly unknown: readonly Deed[];
  readonly passedOn: readonly Deed[];
  /** What the customer was asked about right before, and did not answer. */
  readonly open: readonly Deed[];
}

/** The lines a case was opened with, which came with its first event, and the answer of the turn that opened it, which is there right after. */
export const openingLines = ({ lines, reasons: [first] }: Pick<CaseState, 'lines' | 'reasons'>): readonly Line[] => lines.filter(({ sequence, key }) => sequence === lines[0]?.sequence || (first?.turn !== undefined && key === `a:${first.turn}`));

/** `undefined` for a case whose text is gone. */
export function summaryOf(state: Pick<CaseState, 'lines' | 'reasons' | 'emptied'>): CaseSummary | undefined {
  const [why] = state.reasons;
  if (state.emptied || !why) return undefined;
  const lines = openingLines(state);
  const deeds = lines.flatMap((line) => line.deeds ?? []);
  const of = (outcome: Deed['outcome']): Deed[] => deeds.filter((deed) => deed.outcome === outcome);
  // Only the last question can be open: one before it was answered, or given up. It is not, when something became of its action in the turn that opened the case.
  const before = lines.findLastIndex(({ from, key }) => from === 'assistant' && key !== `a:${why.turn}`);
  const became = new Set(lines.slice(before + 1).flatMap((line) => line.deeds ?? []).map(({ action }) => action));
  if (why.action !== undefined) became.add(why.action);
  const open = (lines[before]?.deeds ?? []).filter(({ outcome, action }) => outcome === 'asked' && !became.has(action));
  return {
    why, asked: lines.filter(({ from, marks = [] }) => from === 'customer' && !marks.includes(PRESS)).slice(-ASKED).map(({ text }) => cut(text, ASKED_CHARS)),
    done: of('done'), refused: of('refused'), failed: of('failed'), unknown: of('unknown'), passedOn: of('passed_on'), open,
  };
}
