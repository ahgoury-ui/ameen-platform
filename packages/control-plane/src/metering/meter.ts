/**
 * The count of a tenant, kept up with its ledger. What is counted is decided by `count` of
 * `@ameen/trust` and by nothing here: this reads the records that came, keeps where it is, and
 * writes the statement that closes a period. Everything it keeps can be made again from the ledger.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, type Clock, type Digest, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import { addAmounts, type ModelGateway } from '@ameen/model-gateway';
import {
  MODELS_COUNTED, Marks, NO_COUNT, PERIOD_CLOSED, count, endOf, figuresIn, openPeriod, periodAfter, periodOf, periodStatement, turnInQuestion,
  type AuditLedger, type Closing, type CountState, type Figures, type LedgerRecord, type ModelsCounted, type PlanSet,
} from '@ameen/trust';

/** Collection of a tenant: where the count is, and each closed period. */
export const METERING = 'control.metering';
const COUNT = 'count';
const PAGE = 1000;
const ATTEMPTS = 20;
/** After the end of a month, before it is closed: what was going on then has ended. */
export const CLOSE_AFTER_MS = 3_600_000;
const SYSTEM = { kind: 'system', id: 'control-plane.metering' } as const;

export interface ClosedPeriod {
  readonly period: string;
  readonly closedAt: string;
  /** The record that closed it. */
  readonly sequence: number;
  readonly hash: Digest;
  readonly figures: Figures;
  /** The plan it is charged by, whole. */
  readonly set: PlanSet | null;
}
export interface Counted {
  readonly state: CountState;
  /** Whether everything that was in the ledger is in it. */
  readonly complete: boolean;
}
export interface Meter {
  /** What was counted last, without looking for more. */
  last(scope: TenantScope): Promise<CountState>;
  /** Counts what came since, at most so many pages of a thousand records. */
  refresh(scope: TenantScope, pages?: number): Promise<Counted>;
  /** Closes every month that is over by a time that is believed: that of `MeteringTime` and no clock. `final`: also the one that runs, because nothing will be counted after it; rejects when it could not. */
  close(scope: TenantScope, options: { readonly overBy: number; readonly final?: boolean }): Promise<void>;
  /** Closed periods, newest first. */
  closed(scope: TenantScope, limit?: number): Promise<readonly ClosedPeriod[]>;
}

export interface MeterDeps {
  readonly storage: Pick<StoragePort, 'documents'>;
  readonly ledger: Pick<AuditLedger, 'read' | 'append'>;
  readonly usage: ModelGateway['usage'];
  readonly clock: Clock;
}

/** The calls to models since the last statement about them, as far as they were added up. */
type Tally = ModelsCounted;
interface Kept {
  readonly state: CountState;
  /** The hash of the last record that was counted. */
  readonly head: string | null;
  readonly tally: Tally;
  readonly version: number;
}
const noTally = (after: number): Tally => ({ after, through: after, calls: 0, inputTokens: 0, outputTokens: 0, costs: {}, unpriced: 0 });
const NOTHING = Object.freeze({ state: NO_COUNT, head: null, tally: noTally(0) });
const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
/** What is open now for somebody who asks at a time. A month that is over is not closed at once, and what comes then belongs to the next. */
export const periodNow = (state: CountState, now: number): string => [openPeriod(state) ?? '', periodOf(now)].sort().at(-1) as string;

class Counting implements Meter {
  readonly #deps: MeterDeps;
  readonly #documents: StoragePort['documents'];

  constructor(deps: MeterDeps) {
    this.#deps = deps;
    this.#documents = deps.storage.documents;
  }

  async #kept(scope: TenantScope): Promise<Kept> {
    const found = await this.#documents.get<JsonObject>(scope, METERING, COUNT);
    return found ? { state: found.value['state'] as unknown as CountState, head: found.value['head'] as string | null, tally: found.value['tally'] as unknown as Tally, version: found.version } : { ...NOTHING, version: 0 };
  }
  async #keep(scope: TenantScope, { version, ...value }: Kept): Promise<Kept> {
    const written = await this.#documents.put(scope, METERING, COUNT, { kind: COUNT, ...value } as unknown as JsonObject, { ifVersion: version });
    return { ...value, version: written.version };
  }

  /** The first statement about a period that holds is the only one. Its document is written before the count goes past it, and never again. */
  async #keepPeriod(scope: TenantScope, { period, sequence, hash, figures, recordedAt, set }: Closing): Promise<void> {
    const closed: ClosedPeriod = { period, closedAt: recordedAt, sequence, hash, figures, set: set ?? null };
    await this.#documents.put(scope, METERING, `period:${period}`, { kind: 'period', ...closed } as unknown as JsonObject, { ifVersion: 0 }).catch((error: unknown) => {
      if (!isConflict(error)) throw error;
    });
  }

  /** Reads back to before a turn began that has to be taken off: whether it was counted is in the ledger only. */
  async #reach(scope: TenantScope, marks: Marks, since: string, first: number): Promise<void> {
    while (!marks.reaches(since) && (marks.first ?? 0) > first) {
      const end = marks.first as number;
      const { records } = await this.#deps.ledger.read(scope, { afterSequence: Math.max(first - 1, end - 1 - PAGE), limit: PAGE });
      const older = records.filter(({ sequence }) => sequence < end);
      if (older.length === 0) return;
      marks.before(older);
    }
  }

  async #countPage(scope: TenantScope, before: CountState, records: readonly LedgerRecord[], first: number, marks: Marks): Promise<CountState> {
    let state = before;
    for (const record of records) {
      const asked = turnInQuestion(record);
      marks.add(record);
      if (asked) await this.#reach(scope, marks, asked.since, first);
      const next = count(state, record, marks.all);
      if (next.closing && next.closing.as !== 'passed_over') await this.#keepPeriod(scope, next.closing);
      state = next.state;
    }
    return state;
  }

  async refresh(scope: TenantScope, pages = 20): Promise<Counted> {
    let now = await this.#kept(scope);
    let marks = new Marks();
    for (let page = 0, lost = 0; page < pages && lost < ATTEMPTS; page += 1) {
      const { after } = now.state;
      // With the last one that was counted, to see that it is still the same.
      const { records: found, bounds } = await this.#deps.ledger.read(scope, { afterSequence: Math.max(0, after - 1), limit: PAGE });
      const [counted] = found;
      if (after > 0 && bounds.firstRetained <= after && (counted?.sequence !== after || counted.hash.value !== now.head)) {
        // It lost its end, and may have grown again since. The ledger is what counts, so it is counted from its beginning; a month that is closed stays closed.
        [now, marks] = [{ ...NOTHING, version: now.version }, new Marks()];
        continue;
      }
      const records = found.filter(({ sequence }) => sequence > after);
      if (records.length === 0) return { state: now.state, complete: true };
      const state = await this.#countPage(scope, now.state, records, bounds.firstRetained, marks);
      try {
        now = await this.#keep(scope, { ...now, state, head: records.at(-1)?.hash.value ?? null });
      } catch (error) {
        if (!isConflict(error)) throw error;
        // Somebody else counted meanwhile: it goes on from where they are.
        [now, marks, lost, page] = [await this.#kept(scope), new Marks(), lost + 1, page - 1];
        continue;
      }
      if (state.after >= bounds.last) return { state, complete: true };
    }
    return { state: now.state, complete: false };
  }

  /** Adds up the calls to models of a period, up to the first call of a later one. `undefined` while there is more than fits in one round. */
  async #callsOf(scope: TenantScope, period: string): Promise<Tally | undefined> {
    let now = await this.#kept(scope);
    if (now.tally.after !== now.state.modelsThrough) now = { ...now, tally: noTally(now.state.modelsThrough) };
    for (let page = 0; page < 200; page += 1) {
      const records = await this.#deps.usage.read(scope, { afterSequence: now.tally.through, limit: 500 });
      const later = records.findIndex(({ at }) => periodOf(at) > period);
      const own = later < 0 ? records : records.slice(0, later);
      let { tally } = now;
      for (const { sequence, inputTokens, outputTokens, cost, currency } of own) {
        const priced = cost !== undefined && currency !== undefined;
        const costs = priced ? { ...tally.costs, [currency]: addAmounts(tally.costs[currency] ?? '0', cost) } : tally.costs;
        tally = { ...tally, through: sequence, calls: tally.calls + 1, inputTokens: tally.inputTokens + inputTokens, outputTokens: tally.outputTokens + outputTokens, costs, unpriced: tally.unpriced + (priced ? 0 : 1) };
      }
      if (own.length === 0) return tally;
      now = await this.#keep(scope, { ...now, tally });
      if (later >= 0) return tally;
    }
    return undefined;
  }

  async #append(scope: TenantScope, type: string, subject: string, data: object): Promise<void> {
    const { ledger, clock } = this.#deps;
    await ledger.append(scope, { type, actor: SYSTEM, subject, data: data as JsonObject, occurredAt: isoTimestamp(clock) });
  }

  /** One try. Two servers may both write a statement; the ledger's order says which one holds, and the other is passed over by everybody. */
  async #closeOne(scope: TenantScope, period: string, final: boolean): Promise<boolean> {
    // Another server that counted meanwhile keeps nothing from being closed: it is tried again from where they are.
    const tally = await this.#callsOf(scope, period).catch((error: unknown) => {
      if (isConflict(error)) return 'again' as const;
      throw error;
    });
    if (tally === 'again') return true;
    if (!tally) return false;
    if (tally.calls > 0) await this.#append(scope, MODELS_COUNTED, `period:${period}`, { period, ...tally });
    const { state, complete } = await this.refresh(scope);
    if (!complete || openPeriod(state) !== period) return complete;
    await this.#append(scope, PERIOD_CLOSED, `period:${period}`, { ...periodStatement(state, period), ...(final ? { final } : {}) });
    return (await this.refresh(scope)).complete;
  }

  async last(scope: TenantScope): Promise<CountState> {
    return (await this.#kept(scope)).state;
  }

  async close(scope: TenantScope, { overBy, final = false }: { readonly overBy: number; readonly final?: boolean }): Promise<void> {
    const over = (state: CountState): string | undefined => {
      const open = openPeriod(state);
      return open !== undefined && (overBy >= endOf(open) + CLOSE_AFTER_MS || (final && open <= periodOf(overBy))) ? open : undefined;
    };
    const pages = final ? 2000 : 20;
    let { state, complete } = await this.refresh(scope, pages);
    // A few more tries than there are months: what slips in between leaves a month for the next try, or for the next round.
    for (let attempt = 0, last = ''; complete && attempt < 3; ) {
      const period = over(state);
      if (period === undefined) return;
      attempt = period === last ? attempt + 1 : 0;
      last = period;
      if (!(await this.#closeOne(scope, period, final))) break;
      ({ state, complete } = await this.refresh(scope, pages));
    }
    if (final) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'metering: the last period could not be closed');
  }

  async closed(scope: TenantScope, limit = 24): Promise<readonly ClosedPeriod[]> {
    const { items } = await this.#documents.query(scope, METERING, { where: { kind: 'period' }, orderBy: { field: 'period', direction: 'desc' }, limit });
    return items.map(({ value: { kind: _kind, ...period } }) => period as unknown as ClosedPeriod);
  }
}

export const createMeter = (deps: MeterDeps): Meter => new Counting(deps);

/** For whoever shows the count: the period that runs, what is in it, and those after it that something was already counted for. */
export const runningOf = (state: CountState, now: number): { readonly period: string; readonly figures: Figures; readonly ends: string } => {
  const period = periodNow(state, now);
  return { period, figures: figuresIn(state, period), ends: `${periodAfter(period)}-01T00:00:00.000Z` };
};
