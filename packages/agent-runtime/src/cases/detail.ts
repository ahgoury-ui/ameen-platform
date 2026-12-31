/** A case as staff see it: a list shows what waits and since when and names no customer; one case shows what was said. Decision 0123. */
import { ErrorCodes, PlatformError, type AuthLevel, type DocumentQuery, type LocalizedText } from '@ameen/kernel';
import type { Held } from '../runs/store.js';
import { dueOf, isGiven, reaches } from './fold.js';
import { summaryOf, type CaseSummary } from './summary.js';
import type { CaseEnd, CasePhase, CaseReason, CaseRow, CaseState, Line, Note } from './types.js';

export interface CaseListOptions {
  readonly state?: string;
  readonly queue?: string;
  readonly limit?: number;
  readonly cursor?: string;
}
export interface CaseView {
  readonly id: string;
  readonly state: CasePhase;
  readonly queue: string;
  readonly title: LocalizedText;
  readonly reasons: readonly CaseReason[];
  /** Its place in the queue: since when the customer wants a person. */
  readonly since: string;
  readonly endedAt?: string;
  readonly end?: CaseEnd;
  readonly holder?: { readonly id: string; readonly since: string };
  /** Whether whoever asks has it. */
  readonly yours: boolean;
  readonly last?: CaseRow['last'];
  /** Since when the customer waits for an answer of a person. */
  readonly owedSince?: string;
  readonly lines: number;
}
export interface LineView extends Omit<Line, 'record' | 'key'> {
  /** For the words of a person: whether the customer has them. */
  readonly fetched?: boolean;
  /** Why their channel did not take it, when it was tried: it waits until they write again, and so does what was written after it. */
  readonly notSent?: string;
}
export interface CaseDetail extends Omit<CaseView, 'lines'> {
  /** Of the last thing that happened: with it, whoever looks again is told only whether something did. */
  readonly sequence: number;
  readonly customerId?: string;
  readonly level: AuthLevel;
  readonly locale: string;
  readonly channel?: string;
  readonly lines: readonly LineView[];
  readonly notes: readonly Note[];
  /** The facts as of the opening. Not there any more when the text is gone. */
  readonly summary?: CaseSummary;
  /** The same, worded by a model. `whole`: it was given every line. */
  readonly worded?: { readonly text: string; readonly whole: boolean };
  /** Something was said before that is not here. */
  readonly missing: boolean;
  /** When something happens by itself, and what. */
  readonly due?: { readonly at: string; readonly what: string };
  /** Something that was written to the customer waits until they sign in as they did. */
  readonly behindSignIn: boolean;
  /** The text of the conversation was removed after its time. */
  readonly textRemoved: boolean;
  readonly runs: readonly { readonly id: string; readonly title: LocalizedText; readonly waitsFor: string }[];
}

const invalid = (reason: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `runtime: ${reason}`, { details: { reason } });
const PHASES: readonly string[] = ['waiting', 'taken', 'closed'];

/** What waits longest first; of those that ended, the newest. */
export function caseQuery({ state = 'waiting', queue, limit = 50, cursor }: CaseListOptions): DocumentQuery {
  if (!PHASES.includes(state)) throw invalid('state_unknown');
  if (!Number.isInteger(limit) || limit < 1) throw invalid('limit_invalid');
  const orderBy = state === 'closed' ? { field: 'endedAt', direction: 'desc' as const } : { field: 'since', direction: 'asc' as const };
  return { where: { state, ...(queue === undefined ? {} : { queue }) }, orderBy, limit: Math.min(limit, 100), ...(cursor === undefined ? {} : { cursor }) };
}

export function rowView({ id, state, queue, title, reasons, since, endedAt, end, holder, last, owedSince, lines }: CaseRow, who: string): CaseView {
  return {
    id, state, queue, title, reasons, since, ...(endedAt === '' ? {} : { endedAt }), ...(end === undefined ? {} : { end }), ...(holder ? { holder } : {}), yours: holder?.id === who && state === 'taken',
    ...(last ? { last } : {}), ...(owedSince === undefined ? {} : { owedSince }), lines,
  };
}

export function caseDetail(state: CaseState, row: CaseRow, who: string, runs: readonly Held[]): CaseDetail {
  const { opening, lines, notes, sequence, level } = state;
  const due = dueOf(state);
  const summary = summaryOf(state);
  const notSent = state.stuck !== undefined && !isGiven(state, state.stuck) ? (state.stuckWhy ?? 'failed') : undefined;
  // The last level the customer wrote at is the one they read at, as far as anybody knows.
  const now = lines.filter(({ from }) => from === 'customer').at(-1)?.level ?? opening.level;
  return {
    ...rowView(row, who), sequence, level, locale: opening.locale, ...(opening.customerId === undefined ? {} : { customerId: opening.customerId }), ...(opening.channel ? { channel: opening.channel.kind } : {}),
    lines: lines.map(({ key: _key, record: _record, sequence: at, ...line }): LineView => ({ ...line, ...(line.from === 'staff' ? { fetched: isGiven(state, at), ...(notSent !== undefined && at >= (state.stuck ?? 0) && !isGiven(state, at) ? { notSent } : {}) } : {}) })),
    notes, ...(summary ? { summary } : {}), ...(state.worded ? { worded: { text: state.worded.text, whole: state.worded.whole } } : {}), missing: opening.missing === true, ...(due && due.what !== 'emptied' ? { due: { at: new Date(due.at).toISOString(), what: due.what } } : {}),
    behindSignIn: state.said.some((said) => !isGiven(state, said.sequence) && !reaches(now, said.level)), textRemoved: state.emptied !== undefined,
    runs: runs.filter(({ record }) => record.waitsFor !== 'ended').map(({ record }) => ({ id: record.id, title: record.flow.title, waitsFor: record.waitsFor })),
  };
}
