/**
 * The check anybody can make with an exported ledger: its records are counted once more, and every
 * statement about a period is held against that. It says nothing of whether the export is genuine:
 * that is `ExportVerifier`'s, and both have to agree.
 */
import { canonicalJson } from '@ameen/kernel';
import type { LedgerRecord } from '../format.js';
import { NO_COUNT, count, figuresIn, nameOfPlan, openPeriod, planFor, type Closing, type CountState, type PlanSet } from './count.js';
import type { Figures } from './figures.js';
import { periodOf } from './figures.js';
import { Marks } from './marks.js';

export interface CountedPeriod extends Closing {
  /** The plan it is charged by, as the ledger has it. Only where the ledger still holds the record that set it. */
  readonly set?: PlanSet;
}

export interface Recount {
  /** No statement differs from the count of the records before it. */
  readonly ok: boolean;
  readonly periods: readonly CountedPeriod[];
  readonly wrong: readonly { readonly period: string; readonly sequence: number; readonly stated: Figures; readonly counted: Figures }[];
  /** What is counted since. It is no statement yet. */
  readonly open: Readonly<Record<string, Figures>>;
  readonly notices: readonly string[];
}

/** The count of the open period as it stood at a record, from the end of its month on. */
interface Stood {
  readonly sequence: number;
  readonly figures: Figures;
  readonly plan: string;
}

export class Recounter {
  #state: CountState = NO_COUNT;
  readonly #marks = new Marks();
  readonly #periods: CountedPeriod[] = [];
  readonly #doubted: { readonly closing: Closing; readonly counted: Figures; readonly honest: boolean }[] = [];
  #stood: Stood[] = [];
  #open: string | undefined;

  add(record: LedgerRecord): void {
    const before = this.#state;
    const { state, closing } = count(before, record, this.#marks.all);
    this.#marks.add(record);
    this.#state = state;
    if (closing) this.#statement(before, closing);
    this.#stands(record);
  }

  #statement(before: CountState, closing: Closing): void {
    if (closing.as !== 'passed_over') {
      const set = planFor(before, closing.period);
      this.#periods.push({ ...closing, ...(set ? { set } : {}) });
    } else if (closing.period === openPeriod(before)) {
      const stood = this.#stood.findLast(({ sequence }) => sequence <= closing.through);
      const honest = stood !== undefined && canonicalJson(stood.figures) === canonicalJson(closing.figures) && stood.plan === canonicalJson(closing.plan);
      this.#doubted.push({ closing, counted: figuresIn(before, closing.period), honest });
    }
  }

  /** While its month runs only the last count is kept; afterwards every change, because a statement may be of any of them. */
  #stands(record: LedgerRecord): void {
    const open = openPeriod(this.#state);
    if (open === undefined) return;
    if (open !== this.#open) this.#stood = [];
    this.#open = open;
    const now: Stood = { sequence: record.sequence, figures: figuresIn(this.#state, open), plan: canonicalJson(nameOfPlan(planFor(this.#state, open))) };
    const last = this.#stood.at(-1);
    if (last && last.figures === now.figures && last.plan === now.plan) return;
    if (periodOf(record.recordedAt) > open) this.#stood.push(now);
    else this.#stood = [now];
  }

  finish(): Recount {
    const closed = new Set(this.#periods.map(({ period }) => period));
    const left = this.#doubted.filter(({ closing }) => !closed.has(closing.period));
    const wrong = left.filter(({ honest }) => !honest).map(({ closing, counted }) => ({ period: closing.period, sequence: closing.sequence, stated: closing.figures, counted }));
    const notices = [
      ...this.#periods.filter(({ as }) => as === 'stated').map(({ period }) => `${period} is stated and signed, and cannot be counted again: the ledger does not hold all of its records any more`),
      ...left.filter(({ honest }) => honest).map(({ closing }) => `${closing.period} is not closed yet: something was recorded while it was being closed`),
    ];
    return { ok: wrong.length === 0, periods: this.#periods, wrong, open: this.#state.months, notices };
  }
}
