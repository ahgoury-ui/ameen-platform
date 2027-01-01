/**
 * The check anybody can make with an exported ledger: its records are counted once more, and every
 * statement about a period is held against that. It says nothing of whether the export is genuine:
 * that is `ExportVerifier`'s, and both have to agree.
 */
import type { LedgerRecord } from '../format.js';
import { NO_COUNT, count, figuresIn, isCountOf, isUnsure, openPeriod, type Closing, type CountState, type Stated } from './count.js';
import type { Figures } from './figures.js';
import { periodOf } from './figures.js';
import { Marks } from './marks.js';

export interface Recount {
  /** No statement differs from the count of the records before it. */
  readonly ok: boolean;
  readonly periods: readonly Closing[];
  readonly wrong: readonly { readonly period: string; readonly sequence: number; readonly stated: Figures; readonly counted: Figures }[];
  /** What is counted since. It is no statement yet. */
  readonly open: Readonly<Record<string, Figures>>;
  readonly notices: readonly string[];
}

/** The count of the open period as it stood at a record, from the end of its month on. */
interface Stood extends Stated {
  readonly sequence: number;
}

/** So many changes at most come in between while a month that still runs is closed. */
const WHILE_IT_RUNS = 50;

export class Recounter {
  #state: CountState = NO_COUNT;
  readonly #marks = new Marks();
  readonly #periods: Closing[] = [];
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
      this.#periods.push(closing);
    } else if (closing.period === openPeriod(before)) {
      const stood = this.#stood.findLast(({ sequence }) => sequence <= closing.through);
      // Where the cut leaves a month in doubt, one that did not hold is no sign of anything.
      const honest = (stood !== undefined && isCountOf(closing, stood)) || isUnsure(before, closing.period);
      this.#doubted.push({ closing, counted: figuresIn(before, closing.period), honest });
    }
  }

  /** While its month runs only the last counts are kept, for a statement that ends it early; afterwards every change, because a statement may be of any of them. */
  #stands(record: LedgerRecord): void {
    const open = openPeriod(this.#state);
    if (open === undefined) return;
    if (open !== this.#open) this.#stood = [];
    this.#open = open;
    const { plans, planAt } = this.#state;
    const now: Stood = { sequence: record.sequence, figures: figuresIn(this.#state, open), plans, planAt };
    const last = this.#stood.at(-1);
    if (last && last.figures === now.figures && last.planAt === planAt && last.plans === plans) return;
    if (periodOf(record.recordedAt) > open) this.#stood.push(now);
    else this.#stood = [...this.#stood.slice(1 - WHILE_IT_RUNS), now];
  }

  finish(): Recount {
    const closed = new Set(this.#periods.map(({ period }) => period));
    // A wrong one is told of also when a true one came after it: a server signed what its ledger did not hold.
    const wrong = this.#doubted.filter(({ honest }) => !honest).map(({ closing, counted }) => ({ period: closing.period, sequence: closing.sequence, stated: closing.figures, counted }));
    const notices = [
      ...this.#periods.filter(({ as }) => as === 'stated').map(({ period }) => `${period} is stated and signed, and cannot be counted again: the ledger does not hold all of its records any more`),
      ...this.#doubted.filter(({ closing, honest }) => honest && !closed.has(closing.period)).map(({ closing }) => `${closing.period} is not closed yet: something was recorded while it was being closed`),
    ];
    return { ok: wrong.length === 0, periods: this.#periods, wrong, open: this.#state.months, notices };
  }
}
