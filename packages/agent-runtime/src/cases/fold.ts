/** What a case is, made from its events in their order. Nothing else decides about one. */
import { AUTH_LEVELS, type AuthLevel, type JsonObject } from '@ameen/kernel';
import { CASE_BOUNDS, type CaseEvent, type CaseRow, type CaseState, type Line } from './types.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Placed = { readonly event: CaseEvent; readonly sequence: number };

export const higher = (a: AuthLevel, b: AuthLevel): AuthLevel => (AUTH_LEVELS.indexOf(a) >= AUTH_LEVELS.indexOf(b) ? a : b);
/** Whether somebody signed in like this may be shown what needs `needed`. A level nobody knows is not reached. */
export const reaches = (level: AuthLevel, needed: AuthLevel): boolean => AUTH_LEVELS.indexOf(needed) >= 0 && AUTH_LEVELS.indexOf(level) >= AUTH_LEVELS.indexOf(needed);

function begun({ event, sequence }: Placed): CaseState | undefined {
  if (event.type === 'emptied') return ofRow(event.data.row as unknown as CaseRow, sequence);
  if (event.type !== 'opened') return undefined;
  const { lines, ...opening } = event.data;
  const state: CaseState = {
    id: opening.id, sequence, phase: 'waiting', opening, queue: opening.queue, title: opening.title, reasons: [opening.reason], level: opening.level, lines: [], notes: [], said: [], chars: 0,
    waitsSince: opening.at, owedSince: opening.at, lastAt: opening.at, endedAt: '', fetched: sequence, also: [], past: [], sent: sequence,
  };
  return lines.reduce((so, line) => ({ ...withLine(so, line, sequence), owedSince: opening.at, lastAt: opening.at }), state);
}

/** A case whose text is gone: what the list showed of it is what there is. */
function ofRow(row: CaseRow, sequence: number): CaseState {
  const { id, key, queue, title, reasons, customerId, persons, level, locale, since, endedAt, times, end, last } = row;
  return {
    id, sequence, phase: 'closed', queue, title, reasons, level, lines: [], notes: [], said: [], chars: 0, waitsSince: since, lastAt: last?.at ?? since, endedAt, fetched: sequence, also: [], past: [], sent: sequence, emptied: row, ...(end === undefined ? {} : { end }),
    opening: { id, key, queue, title, reason: reasons[0] ?? { why: 'asked', at: since }, ...(customerId === undefined ? {} : { customerId }), persons, level, locale, times, record: 0, at: since },
  };
}

function withLine(state: CaseState, line: Line, sequence: number): CaseState {
  const placed = { ...line, sequence };
  const next: Mutable<CaseState> = { ...state, lines: [...state.lines, placed], chars: state.chars + line.text.length, lastAt: line.at };
  if (line.from === 'customer') Object.assign(next, { level: higher(state.level, line.level), owedSince: state.owedSince ?? line.at });
  if (line.from === 'staff') {
    delete next.owedSince;
    if (state.holder) next.holder = { ...state.holder, actedAt: line.at };
    next.said = [...state.said, { sequence, at: line.at, level: line.level, what: 'message', text: line.text, title: state.title }];
  }
  return next;
}

/** The case after one more event. */
export function after(state: CaseState, { event, sequence }: Placed): CaseState {
  const next: Mutable<CaseState> = { ...state, sequence };
  // What becomes of a case is no secret of a level: it names the queue and nothing of what was said.
  const told = (what: 'taken' | 'released' | 'closed', at: string, title = state.title, end?: CaseState['end']): CaseState['said'] => [...state.said, { sequence, at, level: 'anonymous', what, title, ...(end === undefined ? {} : { end }) }];
  switch (event.type) {
    case 'reason': return { ...next, reasons: [...state.reasons, event.data], owedSince: state.owedSince ?? event.data.at };
    case 'line': return withLine(next, event.data, sequence);
    case 'taken': return { ...next, phase: 'taken', holder: { id: event.data.by, persons: event.data.persons, since: event.data.at, actedAt: event.data.at }, said: told('taken', event.data.at) };
    case 'still': return { ...next, ...(state.holder ? { holder: { ...state.holder, actedAt: event.data.at } } : {}) };
    case 'note': return { ...next, notes: [...state.notes, event.data], ...(state.holder ? { holder: { ...state.holder, actedAt: event.data.at } } : {}) };
    case 'released': {
      const { at, queue, title, note } = event.data;
      delete next.holder;
      return { ...next, phase: 'waiting', queue, title, waitsSince: at, notes: note ? [...state.notes, note] : state.notes, owedSince: state.owedSince ?? at, said: told('released', at, title) };
    }
    case 'closed': {
      const { at, end, note } = event.data;
      delete next.owedSince;
      return { ...next, phase: 'closed', end, endedAt: at, notes: note ? [...state.notes, note] : state.notes, said: told('closed', at, state.title, end) };
    }
    case 'fetched': return { ...next, fetched: Math.max(state.fetched, event.data.upTo), also: [...state.also, ...(event.data.also ?? [])] };
    case 'passed': return { ...next, past: [...state.past, ...event.data.past] };
    // What was sent need not be fetched. What could not be sent waits for that, and everything behind it too, so that nothing arrives out of its order.
    case 'sent': {
      const { upTo, failed, why, alone, behind } = event.data;
      if (failed) return { ...next, stuck: upTo, ...(why === undefined ? {} : { stuckWhy: why }) };
      const past = behind ? [...state.past, { sequence: upTo, behind }] : state.past;
      return alone ? { ...next, past, also: [...state.also, upTo] } : { ...next, past, sent: Math.max(state.sent, upTo), fetched: Math.max(state.fetched, upTo) };
    }
    case 'worded': return { ...next, worded: event.data };
    case 'suggested': return { ...next, suggested: event.data.items };
    case 'emptied': return ofRow(event.data.row as unknown as CaseRow, sequence);
    default: return next;
  }
}

export function foldCase(events: readonly { readonly type: string; readonly data: JsonObject; readonly sequence: number }[]): CaseState | undefined {
  let state: CaseState | undefined;
  for (const { type, data, sequence } of events) {
    // The last event of a case that was erased. What stands before it is about to be removed, and nobody adds to it.
    if (type === 'erased') return undefined;
    const placed = { event: { type, data } as unknown as CaseEvent, sequence };
    state = state ? after(state, placed) : begun(placed);
  }
  return state;
}

/** Whether the customer has what was said there. */
export const isGiven = ({ fetched, also }: Pick<CaseState, 'fetched' | 'also'>, sequence: number): boolean => sequence <= fetched || also.includes(sequence);
/** Whether they have everything that was said. */
export const allGiven = (state: CaseState): boolean => state.said.every(({ sequence }) => isGiven(state, sequence));

const ms = (at: string): number => Date.parse(at);

/** When something is to be done about a case though nobody does anything, and what: its next own time. */
export function dueOf(state: CaseState): { readonly at: number; readonly what: 'not_in_time' | 'emptied' | 'nobody' | 'silent' | 'too_long' } | undefined {
  const { opening, phase, holder, owedSince } = state;
  if (phase === 'closed') return state.emptied ? undefined : { at: ms(state.endedAt) + (opening.customerId === undefined ? CASE_BOUNDS.textUnknownMs : CASE_BOUNDS.textMs), what: 'emptied' };
  const over = { at: ms(opening.at) + CASE_BOUNDS.openMs, what: 'too_long' as const };
  const own = phase === 'waiting' ? { at: ms(state.waitsSince) + opening.times.waitMs, what: 'nobody' as const }
    : owedSince === undefined ? { at: ms(state.lastAt) + CASE_BOUNDS.silentMs, what: 'silent' as const }
      : { at: Math.max(ms(owedSince), ms(holder?.actedAt ?? owedSince)) + opening.times.answerMs, what: 'not_in_time' as const };
  return own.at <= over.at ? own : over;
}

export function rowOf(state: CaseState): CaseRow {
  if (state.emptied) return { ...state.emptied, sequence: state.sequence };
  const { id, phase, queue, opening, endedAt, sequence, title, reasons, level, holder, owedSince, end, lines } = state;
  const last = lines.at(-1);
  return {
    id, state: phase, queue, since: opening.at, endedAt, sequence, title, reasons, ...(opening.customerId === undefined ? {} : { customerId: opening.customerId }), key: opening.key, persons: opening.persons, level, locale: opening.locale,
    ...(holder ? { holder: { id: holder.id, since: holder.since } } : {}), ...(last ? { last: { from: last.from, at: last.at } } : {}), ...(owedSince === undefined ? {} : { owedSince }), lines: lines.length, ...(end === undefined ? {} : { end }), times: opening.times,
  };
}

/** The lowest level its conversation can have now, as far as the case says: that of the opening, or of anything its customer wrote since, wherever that was. */
export const levelThere = ({ opening, lines }: Pick<CaseState, 'opening' | 'lines'>): AuthLevel =>
  lines.filter(({ from, sequence }) => from === 'customer' && sequence > 1).reduce((lowest, { level }) => (reaches(lowest, level) ? level : lowest), opening.here ?? opening.level);

/** Whether a line still finds room. The last places are for whoever answers. */
export function hasRoom({ lines, chars }: Pick<CaseState, 'lines' | 'chars'>, from: Line['from'], text: string): boolean {
  const staff = from === 'staff';
  return lines.length < CASE_BOUNDS.lines - (staff ? 0 : CASE_BOUNDS.staffLines) && chars + text.length <= CASE_BOUNDS.chars - (staff ? 0 : CASE_BOUNDS.roomChars);
}
