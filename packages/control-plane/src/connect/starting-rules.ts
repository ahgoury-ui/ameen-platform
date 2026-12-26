/**
 * Where a tenant starts from when it writes rules: those in force, or those of all its packs put
 * together. Nothing here is in force. Each pack's rules keep to that pack's own actions, so that
 * what one pack allows opens nothing of another; the strictest rule that fits decides, as always.
 */
import type { JsonObject } from '@ameen/kernel';
import type { LoadedPack } from '@ameen/packs';
import type { Condition, RuleSet } from '@ameen/policy';
import { plain } from './draft.js';

export interface Start {
  readonly from: 'rules_in_force' | 'packs' | 'nothing';
  readonly start: JsonObject;
}

/** Whether a condition can hold for these actions only, as far as it says so itself. */
function keepsTo(when: Condition, own: ReadonlySet<string>, others: readonly string[]): boolean {
  if ('all' in when) return when.all.some((one) => keepsTo(one, own, others));
  if ('any' in when) return when.any.every((one) => keepsTo(one, own, others));
  if ('not' in when || when.field !== 'action.id') return false;
  const { op, value } = when;
  if (op === 'eq') return own.has(String(value));
  if (op === 'in') return Array.isArray(value) && value.every((one) => own.has(String(one)));
  return op === 'starts_with' && [...own].some((id) => id.startsWith(String(value))) && !others.some((id) => id.startsWith(String(value)));
}

const EMPTY: Omit<RuleSet, 'version'> = { schema: 1, defaultEffect: 'deny', rules: [], limits: [] };

function joined(packs: readonly LoadedPack[]): Omit<RuleSet, 'version'> | undefined {
  const sets = packs.flatMap((pack) => (pack.content.rules ? [{ pack, set: pack.content.rules as unknown as RuleSet }] : []));
  if (sets.length === 0) return undefined;
  if (sets.length === 1) return (sets[0] as (typeof sets)[number]).set;
  const idsOf = ({ content }: LoadedPack): readonly string[] => content.actions.map(({ id }) => id);
  const one = <K extends 'timeZone' | 'amount'>(key: K): Pick<RuleSet, K> | object => ((found) => (found === undefined ? {} : { [key]: found }))(sets.map(({ set }) => set[key]).find((value) => value !== undefined));
  return {
    ...EMPTY, ...one('timeZone'), ...one('amount'),
    description: `Put together from the rules of ${sets.map(({ pack }) => pack.id).join(', ')}.`,
    defaultEffect: sets.some(({ set }) => (set.defaultEffect ?? 'deny') === 'deny') ? 'deny' : 'escalate',
    rules: sets.flatMap(({ pack, set }) => {
      const [own, others] = [new Set(idsOf(pack)), packs.filter((other) => other !== pack).flatMap(idsOf)];
      // What allows is for the pack's own actions. What restricts also holds for actions of no pack, as it does with one pack.
      const allows: Condition = { field: 'action.id', op: 'in', value: [...own] };
      const restricts: Condition = { not: { field: 'action.id', op: 'in', value: others } };
      return set.rules.map((rule) => ({ ...rule, id: `${pack.id}-${rule.id}`, when: keepsTo(rule.when, own, others) ? rule.when : { all: [rule.effect === 'allow' ? allows : restricts, rule.when] } }));
    }),
    limits: sets.flatMap(({ pack, set }) => {
      const own = idsOf(pack);
      return (set.limits ?? []).map((limit) => ({ ...limit, id: `${pack.id}-${limit.id}`, actions: limit.actions.flatMap((id) => (id.endsWith('*') ? own.filter((action) => action.startsWith(id.slice(0, -1))) : [id])) })).filter(({ actions }) => actions.length > 0);
    }),
  };
}

/** `versionOf`: a name for a content, the same for the same, since a version that is stored never changes. */
export function startingRules(active: JsonObject | undefined, packs: readonly LoadedPack[], versionOf: (value: unknown) => string): Start {
  const found = active ?? joined(packs);
  const { version: _version, ...content } = plain(found ?? EMPTY) as JsonObject;
  return { from: active ? 'rules_in_force' : found ? 'packs' : 'nothing', start: { schema: 1, version: `own-${versionOf([content, active ? 'next' : 'first'])}`, ...content } };
}
