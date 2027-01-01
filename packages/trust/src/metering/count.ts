/**
 * What a tenant used, as a function of its signed ledger and of nothing else: `count` takes the
 * records one after the other, and the same records give the same figures wherever it runs, in the
 * server or in the hands of somebody with an exported ledger. It reads no clock and no store.
 * See docs/decisions/0127-what-is-counted-and-what-it-may-cost.md.
 */
import { canonicalJson, type Digest, type JsonObject } from '@ameen/kernel';
import type { LedgerRecord } from '../format.js';
import { NO_CHANNEL, NO_FIGURES, isPeriod, periodAfter, periodOf, plusFigures, type Figures, type ModelsCounted, type More } from './figures.js';

export const PERIOD_CLOSED = 'metering.period.closed';
export const PLAN_SET = 'metering.plan.set';
export const MODELS_COUNTED = 'metering.models.counted';
export const LIMIT_NEAR = 'metering.limit.near';
export const LIMIT_REACHED = 'metering.limit.reached';
export const VOICE_USED = 'voice.sound.used';
export const CALL_TIME = 'call.time.used';
const COMPLETED = 'runtime.turn.completed';
const RESUMED = 'runtime.turn.resumed';
const FAILED = 'runtime.turn.failed';

/** Ends of a turn in which the assistant did something for the customer. */
const TURNS: ReadonlySet<unknown> = new Set(['answered', 'needs_input', 'needs_confirmation', 'needs_step_up', 'handed_off']);
/** A message that a person of the tenant answers. */
const TO_A_PERSON = 'with_person';
/** How many turns that count for nothing are remembered: a slow server may still write the end of one. */
const MOST_FREE = 300;
/** For so long after its last entry a call is remembered: another server at the same step may still write one. */
const CALL_KEPT_MS = 15 * 60_000;
/** After the first record of a ledger that was cut: for so long something may be written that only a record before it explains. */
const EXPLAINED_MS = 24 * 3_600_000;

/** A plan as a tenant was given it: the content is the business of whoever makes it into lines. */
export interface PlanSet {
  /** The first period it is for. */
  readonly from: string;
  /** `null`: from then on without a plan. */
  readonly plan: JsonObject | null;
  /** Under what the system that sends invoices knows the tenant. */
  readonly account?: string;
  /** The decision of two people it came from. */
  readonly change?: string;
}

/** What a count knows of a ledger whose first records are gone. */
export interface Cut {
  /** The time of the first record there is. */
  readonly at: string;
  /** Up to this period the count may differ because of what is gone: then a statement is taken as it is signed. */
  readonly unsure: string;
  /** The last record that changed a figure or the plan: a statement that was made before it was not the one that held. */
  readonly moved: number;
}

export interface CountState {
  /** The last record that is counted. */
  readonly after: number;
  /** The period nothing before which can change any more. Absent while no record says which it is. */
  readonly open?: string;
  /** The ledger did not begin with its first record: the month in which it begins, of which a part may be missing. */
  readonly part?: string;
  readonly cut?: Cut;
  readonly months: Readonly<Record<string, Figures>>;
  /** The last record of the use of models that is in the figures. */
  readonly modelsThrough: number;
  /** Turns that count for nothing, whatever is still written of them. */
  readonly free: readonly string[];
  /** How much of each call that goes on is counted, by the digest that names it, and when that was. */
  readonly calls: Readonly<Record<string, { readonly ms: number; readonly at: string }>>;
  /** The plan that is in force and those to come, by their first period. */
  readonly plans: readonly PlanSet[];
  /** The record that decided on the plan last. */
  readonly planAt: number;
  /** Notices that were given: `<period>:<measure>:<near or reached>`. */
  readonly noted: readonly string[];
}
export const NO_COUNT: CountState = Object.freeze({ after: 0, months: Object.freeze({}), modelsThrough: 0, free: Object.freeze([]), calls: Object.freeze({}), plans: Object.freeze([]), planAt: 0, noted: Object.freeze([]) });

/** A statement of the ledger about a period, and what became of it. */
export interface Closing {
  readonly period: string;
  readonly sequence: number;
  readonly hash: Digest;
  /** `closed`: its figures are the count. `stated`: the records it is about are not all there, so it is taken as signed. `passed_over`: something came in between, or it is wrong. */
  readonly as: 'closed' | 'stated' | 'passed_over';
  readonly figures: Figures;
  /** The plan it is charged by, whole. */
  readonly set?: PlanSet;
  /** The plans it states, and the record that decided on them last. */
  readonly plans: readonly PlanSet[];
  readonly planAt: number;
  /** The last record that its writer had counted. */
  readonly through: number;
  readonly recordedAt: string;
}

/** What a turn that was counted was counted as: for taking it off again. */
export interface Mark {
  readonly at: string;
  readonly channel: string;
  readonly turn: boolean;
  readonly opens: boolean;
}

const dataOf = (record: LedgerRecord): JsonObject => (record.kind === 'entry' ? ((record.body['data'] ?? {}) as JsonObject) : {});
const typeOf = (record: LedgerRecord): unknown => (record.kind === 'entry' ? record.body['type'] : undefined);
const wholeOf = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);

/** The turn a record says a stopped server left, or that it failed, and when that turn began: whoever counts has to know whether it was counted. */
export function turnInQuestion(record: LedgerRecord): { readonly turnId: string; readonly since: string } | undefined {
  const type = typeOf(record);
  if (type !== RESUMED && type !== FAILED) return undefined;
  const { requestId, startedAt } = dataOf(record);
  return typeof requestId === 'string' && typeof startedAt === 'string' && !Number.isNaN(Date.parse(startedAt)) ? { turnId: requestId, since: startedAt } : undefined;
}

/** What a record counts as, should it be the end of a turn. */
export function markOf(record: LedgerRecord): { readonly turnId: string; readonly mark: Mark } | undefined {
  if (typeOf(record) !== COMPLETED) return undefined;
  const { requestId, status, channel, opens, resumed, aside } = dataOf(record);
  if (typeof requestId !== 'string' || (!TURNS.has(status) && status !== TO_A_PERSON) || resumed !== undefined || (aside === true && status !== TO_A_PERSON)) return undefined;
  return { turnId: requestId, mark: { at: record.recordedAt, channel: typeof channel === 'string' ? channel : NO_CHANNEL, turn: status !== TO_A_PERSON, opens: opens === true } };
}

/** Where something recorded at a time belongs: its month, or the open one when its month is closed. */
function placeOf(state: CountState, recordedAt: string): { readonly period: string; readonly late: number } {
  const month = periodOf(recordedAt);
  return state.open !== undefined && month < state.open ? { period: state.open, late: 1 } : { period: month, late: 0 };
}
export const figuresIn = (state: CountState, period: string): Figures => (Object.hasOwn(state.months, period) ? (state.months[period] ?? NO_FIGURES) : NO_FIGURES);

function put(state: CountState, period: string, more: More): CountState {
  return { ...state, months: { ...state.months, [period]: plusFigures(figuresIn(state, period), more) } };
}

function endOfTurn(state: CountState, record: LedgerRecord): CountState {
  const found = markOf(record);
  if (!found || state.free.includes(found.turnId)) return state;
  const { channel, turn, opens } = found.mark;
  const { period, late } = placeOf(state, record.recordedAt);
  return put(state, period, { channel, messages: 1, turns: turn ? 1 : 0, conversations: turn && opens ? 1 : 0, late });
}

/** A turn from before the cut: whether it was counted, and so is taken off in the period that is open, nobody can say who has only what is left. */
function unexplained(state: CountState, record: LedgerRecord): CountState {
  const { cut, open } = state;
  const began = turnInQuestion(record)?.since;
  return cut && open !== undefined && open > cut.unsure && began !== undefined && Date.parse(began) < Date.parse(cut.at) ? { ...state, cut: { ...cut, unsure: open } } : state;
}

/** The customer had to wait for us, or got nothing: the turn is free, and what was counted for it is taken off where it still can be. */
function takeOff(state: CountState, record: LedgerRecord, marks: ReadonlyMap<string, Mark>): CountState {
  const { requestId } = dataOf(record);
  if (typeof requestId !== 'string' || state.free.includes(requestId)) return state;
  const freed = { ...state, free: [...state.free, requestId].slice(-MOST_FREE) };
  const mark = marks.get(requestId);
  if (!mark) return unexplained(freed, record);
  const { period, late } = placeOf(state, mark.at);
  return put(freed, period, { channel: mark.channel, messages: -1, turns: mark.turn ? -1 : 0, conversations: mark.turn && mark.opens ? -1 : 0, late, takenOff: 1 });
}

function receipt(state: CountState, { body, recordedAt }: LedgerRecord): CountState {
  if (body['stage'] !== 'execution' || body['outcome'] !== 'executed') return state;
  const { period, late } = placeOf(state, recordedAt);
  const read = ((body['action'] ?? {}) as JsonObject)['access'] === 'read';
  return put(state, period, read ? { reads: 1, late } : { actions: 1, late });
}

function sound(state: CountState, record: LedgerRecord): CountState {
  const { what, ms } = dataOf(record);
  const { period, late } = placeOf(state, record.recordedAt);
  return what === 'heard' || what === 'spoken' ? put(state, period, { [what === 'heard' ? 'heardMs' : 'spokenMs']: wholeOf(ms), late }) : state;
}

/**
 * An entry says how long a call has lasted, and up to where the ledger knew it before. So the same
 * step written by two servers is counted once, and what an entry that is missing would have said
 * comes with the next one.
 */
function callTime(state: CountState, record: LedgerRecord): CountState {
  const { call, from, ms } = dataOf(record);
  const total = wholeOf(ms);
  if (typeof call !== 'string' || total === 0) return state;
  const at = Date.parse(record.recordedAt);
  const calls = Object.fromEntries(Object.entries(state.calls).filter(([, one]) => at - Date.parse(one.at) <= CALL_KEPT_MS));
  const known = Math.max(wholeOf(from), Object.hasOwn(calls, call) ? (calls[call]?.ms ?? 0) : 0);
  const kept = { ...state, calls: { ...calls, [call]: { ms: Math.max(known, total), at: record.recordedAt } } };
  if (total <= known) return kept;
  const { period, late } = placeOf(state, record.recordedAt);
  return put(kept, period, { callMs: total - known, late });
}

/** Taken only where it goes on from what is counted: of two servers that add up the same calls, the second changes nothing. */
function models(state: CountState, record: LedgerRecord): CountState {
  const { period, ...rest } = dataOf(record);
  const counted = rest as unknown as ModelsCounted;
  const goesOn = counted.after === state.modelsThrough || (state.cut !== undefined && state.modelsThrough === 0);
  if (!isPeriod(period) || !goesOn || !(wholeOf(counted.through) > counted.after)) return state;
  const place = state.open !== undefined && period < state.open ? { period: state.open, late: 1 } : { period, late: 0 };
  return { ...put(state, place.period, { models: counted, late: place.late }), modelsThrough: counted.through };
}

export const openPeriod = (state: CountState): string | undefined => state.open ?? state.part;

/** The plan of a period: the last that was set for it or for an earlier one. */
export function planFor(state: Pick<CountState, 'plans'>, period: string): PlanSet | undefined {
  const set = state.plans.findLast(({ from }) => from <= period);
  return set?.plan ? set : undefined;
}

/**
 * A later decision takes the place of what was decided before it for the same time on. Each names
 * the one it was made over, so that of two that were made over the same one only the first holds.
 */
function plan(state: CountState, record: LedgerRecord): CountState {
  const { from, plan: content, account, change, over } = dataOf(record);
  if (!isPeriod(from) || (over !== state.planAt && !(state.part !== undefined && state.planAt === 0))) return state;
  const open = openPeriod(state) ?? from;
  const first = from < open ? open : from;
  const set: PlanSet = { from: first, plan: typeof content === 'object' && content !== null ? (content as JsonObject) : null, ...(typeof account === 'string' ? { account } : {}), ...(typeof change === 'string' ? { change } : {}) };
  return { ...state, plans: [...state.plans.filter((one) => one.from < first), set], planAt: record.sequence };
}

/** What a statement says of a period: what was used, and under which plans. */
export type Stated = Pick<Closing, 'figures' | 'plans' | 'planAt'>;
type Planned = Pick<Closing, 'plans' | 'planAt'>;
const samePlans = (one: Planned, other: Planned): boolean => one.planAt === other.planAt && canonicalJson(one.plans) === canonicalJson(other.plans);
export const isCountOf = (one: Stated, other: Stated): boolean => canonicalJson(one.figures) === canonicalJson(other.figures) && samePlans(one, other);
/** The statement that closes a period, as a count has it. */
export const periodStatement = (state: CountState, period: string): JsonObject => ({ period, through: state.after, figures: figuresIn(state, period), plans: state.plans, planAt: state.planAt }) as unknown as JsonObject;

/** Whether a period is one that a cut leaves in doubt. */
export const isUnsure = ({ cut, part }: CountState, period: string): boolean => cut !== undefined && (period <= cut.unsure || (part !== undefined && period <= part));

function closing(state: CountState, record: LedgerRecord): { readonly state: CountState; readonly closing?: Closing } {
  const { period, figures, plans, planAt, through } = dataOf(record);
  if (!isPeriod(period) || typeof figures !== 'object' || figures === null || !Array.isArray(plans) || !plans.every((one) => isPeriod((one as JsonObject | null)?.['from']))) return { state };
  const stated = { period, sequence: record.sequence, hash: record.hash, figures: figures as unknown as Figures, plans: plans as unknown as readonly PlanSet[], planAt: wholeOf(planAt), through: wholeOf(through), recordedAt: record.recordedAt };
  const unseen = state.part !== undefined && period <= state.part;
  if ((state.open !== undefined || !unseen) && period !== state.open) return { state, closing: { ...stated, as: 'passed_over' } };
  const same = isCountOf(stated, { figures: figuresIn(state, period), plans: state.plans, planAt: state.planAt });
  // What the cut took may be why it differs. The statement that held is the one after which nothing was counted.
  const signed = !same && isUnsure(state, period) && stated.through >= (state.cut?.moved ?? 0) && (unseen || samePlans(stated, state));
  if (!same && !signed) return { state, closing: { ...stated, as: 'passed_over' } };
  const open = periodAfter(period);
  const { part, ...rest } = state;
  // The records that set the plan may be gone with the others: then the statement is all there is of it.
  const now = unseen || signed ? stated : state;
  const kept = now.plans.findLastIndex(({ from }) => from <= open);
  const set = planFor(now, period);
  return {
    state: {
      ...rest,
      ...(part !== undefined && open <= part ? { part } : {}),
      open,
      months: Object.fromEntries(Object.entries(state.months).filter(([month]) => month > period)),
      plans: now.plans.slice(Math.max(kept, 0)),
      planAt: now.planAt,
      noted: state.noted.filter((note) => note.slice(0, 7) > period),
    },
    closing: { ...stated, ...(set ? { set } : {}), as: unseen || signed ? 'stated' : 'closed' },
  };
}

function noted(state: CountState, record: LedgerRecord, how: string): CountState {
  const { period, measure } = dataOf(record);
  const note = `${String(period)}:${String(measure)}:${how}`;
  return !isPeriod(period) || state.noted.includes(note) ? state : { ...state, noted: [...state.noted, note] };
}

function added(state: CountState, record: LedgerRecord, marks: ReadonlyMap<string, Mark>): { readonly state: CountState; readonly closing?: Closing } {
  if (record.kind === 'receipt') return { state: receipt(state, record) };
  switch (typeOf(record)) {
    case COMPLETED: return { state: endOfTurn(state, record) };
    case RESUMED: case FAILED: return { state: takeOff(state, record, marks) };
    case VOICE_USED: return { state: sound(state, record) };
    case CALL_TIME: return { state: callTime(state, record) };
    case MODELS_COUNTED: return { state: models(state, record) };
    case PLAN_SET: return { state: plan(state, record) };
    case PERIOD_CLOSED: return closing(state, record);
    case LIMIT_NEAR: return { state: noted(state, record, 'near') };
    case LIMIT_REACHED: return { state: noted(state, record, 'reached') };
    default: return { state };
  }
}

/**
 * The next record. `marks`: the turns that were counted, by their id; it has to hold the one that
 * `turnInQuestion` names, if that was counted.
 */
export function count(before: CountState, record: LedgerRecord, marks: ReadonlyMap<string, Mark>): { readonly state: CountState; readonly closing?: Closing } {
  let state = before;
  if (state.after === 0) state = record.sequence === 1 ? { ...state, open: periodOf(record.recordedAt) } : { ...state, part: periodOf(record.recordedAt), cut: { at: record.recordedAt, unsure: periodOf(new Date(Date.parse(record.recordedAt) + EXPLAINED_MS).toISOString()), moved: 0 } };
  const next = added(state, record, marks);
  const { cut } = next.state;
  const moved = cut && (next.state.months !== state.months || next.state.planAt !== state.planAt || cut.unsure !== state.cut?.unsure);
  return { ...next, state: { ...next.state, ...(moved ? { cut: { ...cut, moved: record.sequence } } : {}), after: record.sequence } };
}
