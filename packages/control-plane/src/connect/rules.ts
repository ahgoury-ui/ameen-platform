/** The rules that let a tenant's own actions run, put beside the rules that are in force. */
import { canonicalJson, type JsonValue } from '@ameen/kernel';
import { ADDED_PREFIX, type LoadedPack } from '@ameen/packs';
import type { RuleSet } from '@ameen/policy';
import type { CompiledAction } from './compile.js';
import { plain } from './draft.js';

export interface Rules {
  readonly wanted: JsonValue;
  /** Rules for these actions that a person made stricter or otherwise their own. They stay as they are. */
  readonly kept: readonly string[];
  /** Every rule that is added or becomes another one. */
  readonly changes: readonly RuleChange[];
}
export interface RuleChange {
  readonly rule: string;
  readonly action: string;
  readonly from: string | null;
  readonly to: string;
}

/** What the wizard itself writes for an action: a read may run, a change is confirmed. */
const ruleFor = (id: string, effect: 'allow' | 'confirm') => ({ id: `own-${id.slice(ADDED_PREFIX.length).replace(/_/g, '-')}`, when: { field: 'action.id', op: 'eq', value: id }, effect });

/** The rule set in force, or the pack's for a tenant without one, with a rule for each action. */
export function rulesWith(current: JsonValue, pack: LoadedPack, actions: readonly CompiledAction[], versionOf: (value: unknown) => string): Rules {
  const base = (current ?? pack.content.rules ?? null) as RuleSet | null;
  if (base === null || actions.length === 0) return { wanted: current, kept: [], changes: [] };
  const same = (one: unknown, other: unknown): boolean => canonicalJson(plain(one)) === canonicalJson(plain(other));
  const now = new Map(base.rules.map((rule) => [rule.id, rule]));
  const rules = actions.map(({ id, definition }) => ({ id, rule: ruleFor(id, definition.access === 'read' ? 'allow' : 'confirm') }));
  // What the wizard writes is replaced by something stricter and by nothing else: who made a rule stricter, or wrote another, had a reason.
  const [written, kept]: [typeof rules, string[]] = [[], []];
  for (const one of rules) {
    const found = now.get(one.rule.id);
    if (found === undefined || (one.rule.effect === 'confirm' && same(found, { ...one.rule, effect: 'allow' }))) written.push(one);
    else if (!same(found, one.rule)) kept.push(one.rule.id);
  }
  const changes = written.map(({ id, rule }) => ({ rule: rule.id, action: id, from: now.get(rule.id)?.effect ?? null, to: rule.effect }));
  // The same rules under another version would be a change of nothing.
  if (written.length === 0 && current !== null) return { wanted: current, kept, changes };
  const next = [...base.rules.filter(({ id }) => !written.some(({ rule }) => rule.id === id)), ...written.map(({ rule }) => rule)];
  return { wanted: plain({ ...base, rules: next, version: `own-${versionOf(next)}` }), kept, changes };
}
