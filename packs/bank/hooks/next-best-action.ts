/**
 * At most one suggestion that may help, by the rules of `data/next-best-action.json`. It is given
 * the facts of earlier reads and what is going on in the conversation. A fact that is missing
 * makes a rule not apply; signals that are missing or unknown mean that nothing is suggested.
 * How often it may be asked is a limit in `rules.json`, where it is also switched off at first.
 */
import type { PackHook } from '@ameen/packs';
import { check, listOf, numberOf, rows, table, type Tables, type Text } from './tables.js';

interface SuggestionRule {
  readonly id: string;
  readonly product: string;
  readonly name: string;
  readonly priority: number;
  readonly when: { readonly minAvailable?: number; readonly maxCards?: number; readonly maxFinances?: number; readonly without?: readonly string[]; readonly preference?: readonly string[] };
  readonly reason: Text;
}

/** What says that nothing is going on. Any other signal, known or not, suppresses the suggestion. */
const QUIET = 'none';

export function suggestionHooks(tables: Tables): Readonly<Record<string, PackHook>> {
  const data = table(tables, 'next-best-action');
  const rules = [...rows<SuggestionRule>(data['rules'], 'next-best-action')].sort((a, b) => a.priority - b.priority);
  for (const { id, when } of rules) check(Object.keys(when).length > 0, `the rule ${id} would always apply`);
  const disclaimer = data['disclaimer'] as Text;

  return {
    'next-best-action': async (_scope, { args }) => {
      const signals = listOf(args, 'signals');
      if (signals.length !== 1 || signals[0] !== QUIET) return { status: 'none' };
      const [available, cards, finances] = ['available', 'cards', 'finances'].map((name) => numberOf(args, name));
      const [holds, offered] = [listOf(args, 'holds'), listOf(args, 'offered')];
      const applies = ({ when }: SuggestionRule): boolean =>
        (when.minAvailable === undefined || (available !== undefined && available >= when.minAvailable)) &&
        (when.maxCards === undefined || (cards !== undefined && cards <= when.maxCards)) &&
        (when.maxFinances === undefined || (finances !== undefined && finances <= when.maxFinances)) &&
        (when.without === undefined || (args['holds'] !== undefined && !when.without.some((product) => holds.includes(product)))) &&
        (when.preference === undefined || when.preference.includes(String(args['preference'])));
      const found = rules.find((rule) => !offered.includes(rule.id) && applies(rule));
      return found ? { status: 'suggestion', rule: found.id, product: found.product, name: found.name, reason: found.reason, disclaimer } : { status: 'none' };
    },
  };
}
