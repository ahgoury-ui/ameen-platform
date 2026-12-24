/**
 * Evaluation of a loaded rule set against one request. Pure: no storage, no clock. A condition is
 * true, false or unknown; unknown means a fact it needs is missing or of a type the operator cannot
 * compare. What unknown does to a rule is decided in `matchRules`.
 */
import { AUTH_LEVELS, type AuthLevel, type PolicyEffect, type PolicyReason, type PolicyRequest } from '@ameen/kernel';
import { compareDecimal, parseDecimal } from '../decimal.js';
import { ORDERED_VALUES, factsOf, fieldKind, type Facts, type FieldKind } from './fields.js';
import type { LoadedRuleSet } from './load.js';
import type { Comparison, Condition, Rule } from './types.js';

/** `undefined` is unknown. */
export type Truth = boolean | undefined;

const isPrimitive = (value: unknown): value is string | number | boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function equal(kind: FieldKind, fact: unknown, value: unknown): Truth {
  if (!isPrimitive(fact)) return undefined;
  const numeric = kind === 'decimal' || kind === 'number' || typeof fact === 'number' || typeof value === 'number';
  if (!numeric) return fact === value;
  const [left, right] = [parseDecimal(fact), parseDecimal(value)];
  if (left && right) return compareDecimal(left, right) === 0;
  // A number that is not an exact decimal cannot be compared; a text that is not a number is simply not equal to one.
  return kind !== 'dynamic' || (typeof fact === 'number' && !left) ? undefined : false;
}

/** The sign of fact minus value, or `undefined` when they cannot be put in order. */
function order(kind: FieldKind, fact: unknown, value: unknown): number | undefined {
  const ordered = ORDERED_VALUES[kind];
  if (ordered) {
    const rank = ordered.indexOf(fact as string);
    return rank < 0 ? undefined : Math.sign(rank - ordered.indexOf(value as string));
  }
  if (kind === 'date') return typeof fact !== 'string' ? undefined : fact < (value as string) ? -1 : fact === value ? 0 : 1;
  const [left, right] = [parseDecimal(fact), parseDecimal(value)];
  return left && right ? compareDecimal(left, right) : undefined;
}

function anyEqual(kind: FieldKind, fact: unknown, values: readonly unknown[]): Truth {
  let unknown = false;
  for (const value of values) {
    const result = equal(kind, fact, value);
    if (result === true) return true;
    unknown ||= result === undefined;
  }
  return unknown ? undefined : false;
}

const negate = (truth: Truth): Truth => (truth === undefined ? undefined : !truth);
const minutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

function contains(kind: FieldKind, fact: unknown, value: unknown): Truth {
  if (typeof fact === 'string') return typeof value === 'string' ? fact.includes(value) : undefined;
  if (Array.isArray(fact) && fact.length <= 1000) return fact.length === 0 ? false : anyEqual(kind, value, fact);
  return undefined;
}

function compare({ field, op, value }: Comparison, facts: Facts): Truth {
  const fact = facts(field);
  const present = fact !== undefined && fact !== null;
  if (op === 'exists') return present === value;
  if (!present) return undefined;
  const kind = fieldKind(field) ?? 'dynamic';
  const sign = (bound: unknown): number | undefined => order(kind, fact, bound);
  switch (op) {
    case 'eq':
      return equal(kind, fact, value);
    case 'neq':
      return negate(equal(kind, fact, value));
    case 'in':
      return anyEqual(kind, fact, value as readonly unknown[]);
    case 'not_in':
      return negate(anyEqual(kind, fact, value as readonly unknown[]));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const result = sign(value);
      if (result === undefined) return undefined;
      return op === 'gt' ? result > 0 : op === 'gte' ? result >= 0 : op === 'lt' ? result < 0 : result <= 0;
    }
    case 'between': {
      const [low, high] = [sign((value as readonly unknown[])[0]), sign((value as readonly unknown[])[1])];
      return low === undefined || high === undefined ? undefined : low >= 0 && high <= 0;
    }
    case 'starts_with':
      return typeof fact === 'string' ? fact.startsWith(value as string) : undefined;
    case 'ends_with':
      return typeof fact === 'string' ? fact.endsWith(value as string) : undefined;
    case 'contains':
      return contains(kind, fact, value);
    case 'time_between': {
      if (typeof fact !== 'number') return undefined;
      const [from, to] = [minutes((value as readonly string[])[0] as string), minutes((value as readonly string[])[1] as string)];
      // From the first time up to, not including, the second; a period that ends before it starts runs past midnight.
      return from < to ? fact >= from && fact < to : fact >= from || fact < to;
    }
    default:
      return undefined;
  }
}

/** False wins in `all`, true wins in `any`; otherwise one unknown makes the whole unknown. */
export function evaluateCondition(condition: Condition, facts: Facts): Truth {
  if ('all' in condition || 'any' in condition) {
    const every = 'all' in condition;
    let unknown = false;
    for (const child of every ? condition.all : (condition as { any: readonly Condition[] }).any) {
      const result = evaluateCondition(child, facts);
      if (result === !every) return !every;
      unknown ||= result === undefined;
    }
    return unknown ? undefined : every;
  }
  if ('not' in condition) return negate(evaluateCondition(condition.not, facts));
  return compare(condition, facts);
}

/** Most restrictive first: an effect later in this list never overrides one before it. */
export const EFFECT_PRECEDENCE: readonly PolicyEffect[] = Object.freeze(['deny', 'escalate', 'step_up', 'confirm', 'allow'] as const);
export const moreRestrictive = (left: PolicyEffect, right: PolicyEffect): PolicyEffect => (EFFECT_PRECEDENCE.indexOf(left) <= EFFECT_PRECEDENCE.indexOf(right) ? left : right);

export interface RuleMatch {
  readonly rule: Rule;
  /** The rule applies because its condition could not be evaluated, not because it held. */
  readonly unevaluable: boolean;
}

const authRank = (level: AuthLevel): number => AUTH_LEVELS.indexOf(level);

/**
 * The rules that apply. A rule whose condition is true applies. A rule whose condition is unknown
 * applies when its effect restricts (leaving a fact out must not get a request past a restriction)
 * and does not apply when its effect is `allow` (what cannot be evaluated never allows). A `step_up`
 * rule asks for a level; it does not apply to a customer who is already at that level.
 */
export function matchRules(rules: readonly Rule[], facts: Facts, request: PolicyRequest): RuleMatch[] {
  const matches: RuleMatch[] = [];
  for (const rule of rules) {
    const truth = evaluateCondition(rule.when, facts);
    if (truth === false || (truth === undefined && rule.effect === 'allow')) continue;
    if (rule.effect === 'step_up' && authRank(request.customer.authLevel) >= authRank(rule.requiredAuthLevel ?? 'step_up')) continue;
    matches.push({ rule, unevaluable: truth === undefined });
  }
  return matches;
}

/** What the rules alone say, before limits: the effect, the rules behind it, and why. */
export interface RuleOutcome {
  readonly effect: PolicyEffect;
  /** The applying rules with the winning effect, in rule order. Empty when the default decided. */
  readonly rules: readonly Rule[];
  readonly reasons: readonly [PolicyReason, ...PolicyReason[]];
}

const MAX_REASONS = 8;

/**
 * Evaluates the rules of a loaded set for a request at a moment. The most restrictive effect among
 * the applying rules wins (`EFFECT_PRECEDENCE`); with no applying rule, the set's default.
 */
export function evaluateRules(loaded: LoadedRuleSet, request: PolicyRequest, atMs: number): RuleOutcome {
  const { content } = loaded;
  const facts = factsOf(request, atMs, { ...(content.timeZone === undefined ? {} : { timeZone: content.timeZone }), ...(content.amount === undefined ? {} : { amount: content.amount }) });
  const matches = matchRules(content.rules, facts, request);
  if (matches.length === 0) return { effect: content.defaultEffect ?? 'deny', rules: [], reasons: [{ code: 'no_rule_matched' }] };
  const effect = matches.map((match) => match.rule.effect).reduce(moreRestrictive);
  const winners = matches.filter((match) => match.rule.effect === effect);
  const reasons = winners.slice(0, MAX_REASONS).map(({ rule, unevaluable }): PolicyReason => {
    const message = rule.reason?.message;
    return { code: unevaluable ? 'rule_unevaluable' : (rule.reason?.code ?? 'rule_matched'), ruleId: rule.id, ...(message === undefined || unevaluable ? {} : { message }) };
  });
  return { effect, rules: winners.map((match) => match.rule), reasons: reasons as [PolicyReason, ...PolicyReason[]] };
}
