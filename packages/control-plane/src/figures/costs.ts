/** The cost view: days, models and the budget, from the figures of the days. */
import { addAmounts, type Budgets, type Spend, type Spent } from '@ameen/model-gateway';
import type { Day } from './fold.js';
import { sumRows, type UsageDay, type UsageRow } from './usage.js';

const MOST_MODELS = 100;

/** One amount in one currency. There is more than one only after the operator changed the currency. */
export interface Amount {
  readonly currency: string;
  readonly amount: string;
}
interface Sums {
  readonly calls: number;
  readonly failed: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly tokens: number;
  readonly estimatedTokens: number;
  /** Tokens of models without a price: what they cost is not known here. */
  readonly unpricedTokens: number;
  readonly costs: readonly Amount[];
  /** The same as text, for a list. */
  readonly cost: string;
}
export interface CostDay extends Sums {
  readonly day: string;
  /** Tokens against those of the busiest day shown, from 0 to 1. */
  readonly ofBusiest: number;
  /** Against the daily budget that holds now; more than 1 when a larger one held then. */
  readonly ofBudget?: number;
}
export interface BudgetView {
  readonly id: 'day' | 'month';
  /** `2026-12-25` or `2026-12`. */
  readonly period: string;
  readonly tokens: number;
  readonly tokenLimit?: number;
  readonly ofTokens?: number;
  readonly cost: string;
  readonly costLimit?: string;
  readonly ofCost?: number;
}
export interface Costs {
  readonly timeZone: string;
  /** Whether every record is counted. False for a while after an upgrade, or where very much happens. */
  readonly complete: boolean;
  readonly total: Sums;
  readonly budget: readonly BudgetView[];
  /** Newest first. */
  readonly days: readonly CostDay[];
  /** By model and kind of channel, the largest first. */
  readonly models: readonly (UsageRow & { readonly tokens: number; readonly ofTokens: number })[];
}

const tokensOf = ({ inputTokens, outputTokens }: UsageRow): number => inputTokens + outputTokens;
const total = (rows: readonly UsageRow[], of: (row: UsageRow) => number): number => rows.reduce((sum, row) => sum + of(row), 0);

function sumsOf(rows: readonly UsageRow[]): Sums {
  const amounts = new Map<string, string>();
  for (const { currency, cost } of rows) if (currency !== '') amounts.set(currency, addAmounts(amounts.get(currency) ?? '0', cost));
  const costs = [...amounts].map(([currency, amount]) => ({ currency, amount }));
  return {
    calls: total(rows, ({ calls }) => calls), failed: total(rows, ({ failed }) => failed), inputTokens: total(rows, ({ inputTokens }) => inputTokens), outputTokens: total(rows, ({ outputTokens }) => outputTokens),
    tokens: total(rows, tokensOf), estimatedTokens: total(rows, ({ estimatedTokens }) => estimatedTokens), unpricedTokens: total(rows.filter(({ currency }) => currency === ''), tokensOf),
    costs, cost: costs.map(({ currency, amount }) => `${amount} ${currency}`).join(' + '),
  };
}

/** A share for a bar. It is for the eye: the amounts themselves are exact. */
const share = (part: number | string, of: number | string | undefined): number | undefined => (of === undefined || Number(of) <= 0 ? undefined : Number(part) / Number(of));
const given = (value: object): object => Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined));

function budgetView(id: BudgetView['id'], used: Spend & { readonly key: string }, limit: Budgets['daily']): BudgetView {
  return given({ id, period: used.key, tokens: used.tokens, tokenLimit: limit?.tokens, ofTokens: share(used.tokens, limit?.tokens), cost: used.cost, costLimit: limit?.cost, ofCost: share(used.cost, limit?.cost) }) as BudgetView;
}

/** The larger of the two shares of the daily budget: the first that is used up stops the calls. */
function ofBudget({ tokens, costs }: Sums, daily: Budgets['daily']): number | undefined {
  const shares = [share(tokens, daily?.tokens), costs.length === 1 ? share(costs[0]?.amount ?? '0', daily?.cost) : undefined].filter((one) => one !== undefined);
  return shares.length === 0 ? undefined : Math.max(...shares);
}

export function costsOf(days: readonly Day<UsageDay>[], budgets: Budgets | 'unlimited', spent: Spent): Omit<Costs, 'timeZone' | 'complete'> {
  const [daily, monthly] = budgets === 'unlimited' ? [] : [budgets.daily, budgets.monthly];
  const summed = days.map(({ day, figures }) => ({ day, ...sumsOf(figures.rows) }));
  const busiest = Math.max(0, ...summed.map(({ tokens }) => tokens));
  const models = sumRows(days.flatMap(({ figures }) => figures.rows), 10 * MOST_MODELS);
  const all = sumsOf(models);
  return {
    total: all,
    budget: [budgetView('day', spent.day, daily), budgetView('month', spent.month, monthly)],
    days: summed.map((one) => given({ ...one, ofBusiest: share(one.tokens, busiest) ?? 0, ofBudget: ofBudget(one, daily) }) as CostDay).reverse(),
    models: [...models].sort((a, b) => tokensOf(b) - tokensOf(a) || b.calls - a.calls).slice(0, MOST_MODELS).map((row) => ({ ...row, tokens: tokensOf(row), ofTokens: share(tokensOf(row), all.tokens) ?? 0 })),
  };
}
