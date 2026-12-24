/**
 * Daily and monthly budgets of a tenant. Before a call its largest possible use is reserved, after
 * it the reservation is replaced by what was used, so calls that run at the same time, on one node
 * or on several, can never together spend more than the budget. Both periods are in one record that
 * is changed only by compare-and-set: a reservation is taken in both or in neither.
 *
 * What cannot be read or written refuses the call. A process that dies between the two steps leaves
 * its reservation standing until the period ends, which errs to the side of spending less. A record
 * that was damaged refuses calls until its period is over, or until an operator deletes it.
 */
import { ErrorCodes, tenantIdOf, type Clock, type JsonObject, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { compareDecimal, parseDecimal, type Decimal } from '@ameen/policy';
import { fail, isConflict, objectOf } from './common.js';
import { AMOUNT_TEXT, addAmounts, subtractAmounts } from './money.js';
import type { Budgets, PeriodBudget } from './routing/settings.js';

export const BUDGET_NAMESPACE = 'model.budget';
const BUDGET_KEY = 'spent';
const MAX_ATTEMPTS = 64;
const [DAY, MONTH] = [/^\d{4}-\d\d-\d\d$/, /^\d{4}-\d\d$/];
const MOST_COST = '9'.repeat(18);

export interface Spend {
  readonly tokens: number;
  /** Decimal text; `0` for a route without a price. */
  readonly cost: string;
}

interface Period extends Spend {
  /** `2026-12-25` or `2026-12`, in the tenant's time zone. */
  readonly key: string;
}

export interface Spent {
  readonly day: Period;
  readonly month: Period;
}

export interface Reservation extends Spend {
  readonly day: string;
  readonly month: string;
}

export interface BudgetBook {
  /** `undefined` when the amount does not fit in what is left. */
  reserve(scope: TenantScope, budgets: Budgets | 'unlimited', amount: Spend): Promise<Reservation | undefined>;
  /** Replaces a reservation by what was used. Called once per reservation. */
  settle(scope: TenantScope, reservation: Reservation, used: Spend): Promise<void>;
  spent(scope: TenantScope, budgets: Budgets | 'unlimited'): Promise<Spent>;
}

/** The calendar day at a place, as `YYYY-MM-DD`. */
export function dayAt(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const part = (type: string): string => parts.find((one) => one.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

function periodOf(value: unknown, pattern: RegExp): Period {
  const { key, tokens, cost } = objectOf(value);
  if (typeof key !== 'string' || !pattern.test(key) || !Number.isSafeInteger(tokens) || (tokens as number) < 0 || typeof cost !== 'string' || !AMOUNT_TEXT.test(cost)) {
    throw fail(ErrorCodes.UNAVAILABLE, 'budget_unreadable');
  }
  return { key, tokens: tokens as number, cost };
}

/**
 * The count of the running period. One that is stored under a later name is kept: another node, or
 * the time zone before a change, is already there, and going back would open the period again empty.
 */
function current(value: unknown, pattern: RegExp, key: string): Period {
  const stored = objectOf(value)['key'];
  // An ended period is over whatever its record says, so a damaged one refuses calls no longer than it lasts.
  if (typeof stored === 'string' && pattern.test(stored) && stored < key) return { key, tokens: 0, cost: '0' };
  return periodOf(value, pattern);
}

const decimal = (text: string): Decimal => parseDecimal(text) as Decimal;
/** Never more than can be read back. */
const plus = (period: Period, amount: Spend): Period => {
  const cost = addAmounts(period.cost, amount.cost);
  return { key: period.key, tokens: Math.min(Number.MAX_SAFE_INTEGER, period.tokens + amount.tokens), cost: AMOUNT_TEXT.test(cost) ? cost : MOST_COST };
};
const minus = (period: Period, amount: Spend): Period => ({ key: period.key, tokens: Math.max(0, period.tokens - amount.tokens), cost: subtractAmounts(period.cost, amount.cost) });

function within(period: Period, budget: PeriodBudget | undefined): boolean {
  if (budget?.tokens !== undefined && period.tokens > budget.tokens) return false;
  return budget?.cost === undefined || compareDecimal(decimal(period.cost), decimal(budget.cost)) <= 0;
}

type InLane = <T>(scope: TenantScope, task: () => Promise<T>) => Promise<T>;

/** Changes of one tenant wait for each other in this process, so that only nodes compete in the store. */
function createLanes(): InLane {
  const lanes = new Map<string, Promise<unknown>>();
  return async (scope, task) => {
    const tenant = tenantIdOf(scope);
    const before = lanes.get(tenant) ?? Promise.resolve();
    const run = before.then(task, task);
    const settled = run.catch(() => undefined);
    lanes.set(tenant, settled);
    try {
      return await run;
    } finally {
      if (lanes.get(tenant) === settled) lanes.delete(tenant);
    }
  };
}

export function createBudgetBook(deps: { readonly kv: KeyValueStore; readonly clock: Clock }): BudgetBook {
  const { kv, clock } = deps;
  const inLane = createLanes();

  async function read(scope: TenantScope, day: string): Promise<{ readonly spent: Spent; readonly version: number }> {
    const entry = await kv.get<JsonObject>(scope, BUDGET_NAMESPACE, BUDGET_KEY);
    if (!entry) return { spent: { day: { key: day, tokens: 0, cost: '0' }, month: { key: day.slice(0, 7), tokens: 0, cost: '0' } }, version: 0 };
    const spent = { day: current(entry.value['day'] ?? null, DAY, day), month: current(entry.value['month'] ?? null, MONTH, day.slice(0, 7)) };
    return { spent, version: entry.version };
  }

  /** Changes the record until the change holds. An `edit` that returns nothing changes nothing. */
  async function change(scope: TenantScope, day: string, edit: (spent: Spent) => Spent | undefined): Promise<Spent | undefined> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { spent, version } = await read(scope, day);
      const next = edit(spent);
      if (!next) return undefined;
      try {
        await kv.set(scope, BUDGET_NAMESPACE, BUDGET_KEY, next as unknown as JsonObject, { ifVersion: version });
        return next;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
    throw fail(ErrorCodes.UNAVAILABLE, 'budget_contended');
  }

  const today = (budgets: Budgets | 'unlimited'): string => dayAt(clock.now(), budgets === 'unlimited' ? 'UTC' : (budgets.timeZone ?? 'UTC'));

  async function guarded<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      const known = objectOf((error as { details?: unknown }).details)['reason'];
      if (known === 'budget_unreadable' || known === 'budget_contended') throw error;
      throw fail(ErrorCodes.UNAVAILABLE, 'budget_unavailable');
    }
  }

  return {
    async reserve(scope, budgets, amount) {
      const [daily, monthly] = budgets === 'unlimited' ? [] : [budgets.daily, budgets.monthly];
      const spent = await inLane(scope, () =>
        guarded(() =>
          change(scope, today(budgets), ({ day, month }) => {
            const next = { day: plus(day, amount), month: plus(month, amount) };
            return within(next.day, daily) && within(next.month, monthly) ? next : undefined;
          }),
        ),
      );
      return spent && { ...amount, day: spent.day.key, month: spent.month.key };
    },
    async settle(scope, reservation, used) {
      const replace = (period: Period, key: string): Period => (period.key === key ? plus(minus(period, reservation), used) : period);
      await inLane(scope, () => guarded(() => change(scope, reservation.day, ({ day, month }) => ({ day: replace(day, reservation.day), month: replace(month, reservation.month) }))));
    },
    spent: (scope, budgets) => guarded(async () => (await read(scope, today(budgets))).spent),
  };
}
