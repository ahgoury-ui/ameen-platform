/** An estimate of zakat by the method and the prices of `data/zakat.json`. An estimate, and it says so. */
import type { PackHook } from '@ameen/packs';
import { check, member, numberOf, positive, table, type Tables, type Text } from './tables.js';

const cents = (value: number): number => Math.round(value * 100) / 100;

export function zakatHooks(tables: Tables): Readonly<Record<string, PackHook>> {
  const data = table(tables, 'zakat');
  const [rate, grams, gold, silver] = ['rate', 'thresholdGoldGrams', 'goldPerGram', 'silverPerGram'].map((name) => positive(member(data, name), `zakat ${name}`)) as [number, number, number, number];
  check(rate < 1, 'zakat rate is not a share');
  const { currency, disclaimer } = data as unknown as { currency: string; disclaimer: Text };
  const threshold = cents(grams * gold);
  const basis = { threshold, thresholdGoldGrams: grams, goldPerGram: gold, silverPerGram: silver, currency, disclaimer };

  return {
    'zakat-threshold': async () => basis,
    'zakat-estimate': async (_scope, { args }) => {
      const value = (name: string): number => numberOf(args, name) ?? 0;
      const total = cents(Math.max(0, value('savings') + value('goldGrams') * gold + value('silverGrams') * silver + value('tradeGoods') - value('debtsDue')));
      const reached = total >= threshold;
      return { status: 'estimate', total, reached, estimate: reached ? cents(total * rate) : 0, ...basis };
    },
  };
}
