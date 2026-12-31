/**
 * Evaluation of a loaded rule set against one request. Pure: no storage, no clock. A condition is
 * true, false or unknown; unknown means a fact it needs is missing or of a type the operator cannot
 * compare. What unknown does to a rule is decided in `matchRules`.
 */
import { AUTH_LEVELS, type AuthLevel, type PolicyEffect, type PolicyReason, type PolicyRequest } from '@ameen/kernel';
import { compareDecimal, parseDecimal } from '../decimal.js';
import { ORDERED_VALUES, UNTOLD, factsOf, fieldKind, type FactSettings, type Facts, type FieldKind } from './fields.js';
import type { LoadedRuleSet } from './load.js';
import type { Comparison, Condition, Rule, RuleSet } from './types.js';

/** `undefined` is unknown. */
export type Truth = boolean | undefined;

const isPrimitive = (value: unknown): value is string | number | boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

/**
 * The work one decision may do, counted in values compared. A rule set within the load limits and a
 * request with lists within theirs stay far below it; it is there so that no request, however
 * built, makes one decision long. Used up: the evaluation stops and the request is refused.
 */
export interface Budget {
  left: number;
}
export const DECISION_BUDGET = 100_000;
/** A list in a request longer than this is not searched: the comparison is unknown. */
const MAX_FACT_LIST = 64;
/** A text in a request longer than this is not compared by any operator: the comparison is unknown. */
const MAX_FACT_TEXT = 4096;

function spend(budget: Budget, units = 1): void {
  budget.left -= units;
  if (budget.left < 0) throw new RangeError('the rules need more work than one decision may take');
}

/**
 * Whether a fact equals an operand. The operand says what type is expected, and a fact of another
 * type is unknown, never "not equal":
 * - operand true or false: the fact must be a boolean;
 * - operand a number, or a text in decimal form (`12`, `-0.50`; no spaces, exponent or sign `+`): the
 *   fact must be a number or a text in that same form, and the two are compared as exact decimals;
 * - operand any other text: the fact must be a text, and the two are compared as texts.
 * Fields with a fixed text type are always compared as texts.
 */
function equal(kind: FieldKind, fact: unknown, value: unknown): Truth {
  if (!isPrimitive(fact) || (typeof fact === 'string' && fact.length > MAX_FACT_TEXT)) return undefined;
  if (typeof value === 'boolean' || typeof fact === 'boolean') return typeof value === typeof fact ? fact === value : undefined;
  const numericField = kind === 'decimal' || kind === 'number';
  const right = numericField || kind === 'dynamic' ? parseDecimal(value as string | number) : undefined;
  if (!right && !numericField) return typeof fact === 'string' && typeof value === 'string' ? fact === value : undefined;
  const left = parseDecimal(fact);
  return left && right ? compareDecimal(left, right) === 0 : undefined;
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

function anyEqual(kind: FieldKind, fact: unknown, values: readonly unknown[], budget: Budget): Truth {
  spend(budget, values.length);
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

/** A text contains a text; a list contains a value that one of its members equals. A member of another type makes that unknown, unless one does equal. */
function contains(kind: FieldKind, fact: unknown, value: unknown, budget: Budget): Truth {
  if (typeof fact === 'string') return typeof value === 'string' && fact.length <= MAX_FACT_TEXT ? fact.includes(value) : undefined;
  if (!Array.isArray(fact) || fact.length > MAX_FACT_LIST) return undefined;
  spend(budget, fact.length);
  let unknown = false;
  for (const member of fact) {
    const result = equal(kind, member, value);
    if (result === true) return true;
    unknown ||= result === undefined;
  }
  return unknown ? undefined : false;
}

function compare({ field, op, value }: Comparison, facts: Facts, budget: Budget): Truth {
  spend(budget);
  const fact = facts(field);
  if (fact === UNTOLD) return undefined;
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
      return anyEqual(kind, fact, value as readonly unknown[], budget);
    case 'not_in':
      return negate(anyEqual(kind, fact, value as readonly unknown[], budget));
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
      return typeof fact === 'string' && fact.length <= MAX_FACT_TEXT ? fact.startsWith(value as string) : undefined;
    case 'ends_with':
      return typeof fact === 'string' && fact.length <= MAX_FACT_TEXT ? fact.endsWith(value as string) : undefined;
    case 'contains':
      return contains(kind, fact, value, budget);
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
export function evaluateCondition(condition: Condition, facts: Facts, budget: Budget = { left: DECISION_BUDGET }): Truth {
  if ('all' in condition || 'any' in condition) {
    const every = 'all' in condition;
    let unknown = false;
    for (const child of every ? condition.all : (condition as { any: readonly Condition[] }).any) {
      const result = evaluateCondition(child, facts, budget);
      if (result === !every) return !every;
      unknown ||= result === undefined;
    }
    return unknown ? undefined : every;
  }
  if ('not' in condition) return negate(evaluateCondition(condition.not, facts, budget));
  return compare(condition, facts, budget);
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
 * Whether a rule applies. A rule whose condition is true applies. A rule whose condition is unknown
 * applies when its effect restricts (leaving a fact out must not get a request past a restriction)
 * and does not apply when its effect is `allow` (what cannot be evaluated never allows). A `step_up`
 * rule asks for a level; it does not apply to a customer who is already at that level.
 */
export function applies(rule: Rule, truth: Truth, level: AuthLevel): boolean {
  if (truth === false || (truth === undefined && rule.effect === 'allow')) return false;
  return rule.effect !== 'step_up' || authRank(level) < authRank(rule.requiredAuthLevel ?? 'step_up');
}

/** The rules that apply, in their order. */
export function matchRules(rules: readonly Rule[], facts: Facts, request: PolicyRequest): RuleMatch[] {
  const matches: RuleMatch[] = [];
  const budget: Budget = { left: DECISION_BUDGET };
  for (const rule of rules) {
    const truth = evaluateCondition(rule.when, facts, budget);
    if (applies(rule, truth, request.customer.authLevel)) matches.push({ rule, unevaluable: truth === undefined });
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

/** What reading a fact needs to know of a rule set. */
export const settingsOf = ({ timeZone, amount }: RuleSet): FactSettings => ({ ...(timeZone === undefined ? {} : { timeZone }), ...(amount === undefined ? {} : { amount }) });

/** Evaluates the rules of a loaded set for a request at a moment. */
export function evaluateRules({ content }: LoadedRuleSet, request: PolicyRequest, atMs: number): RuleOutcome {
  return outcomeOf(content, matchRules(content.rules, factsOf(request, atMs, settingsOf(content)), request));
}

/** The most restrictive effect among the applying rules wins (`EFFECT_PRECEDENCE`); with no applying rule, the set's default. */
export function outcomeOf(content: Pick<RuleSet, 'defaultEffect'>, matches: readonly RuleMatch[]): RuleOutcome {
  if (matches.length === 0) return { effect: content.defaultEffect ?? 'deny', rules: [], reasons: [{ code: 'no_rule_matched' }] };
  const effect = matches.map((match) => match.rule.effect).reduce(moreRestrictive);
  const winners = matches.filter((match) => match.rule.effect === effect);
  const reasons = winners.slice(0, MAX_REASONS).map(({ rule, unevaluable }): PolicyReason => {
    const message = rule.reason?.message;
    return { code: unevaluable ? 'rule_unevaluable' : (rule.reason?.code ?? 'rule_matched'), ruleId: rule.id, ...(message === undefined || unevaluable ? {} : { message }) };
  });
  return { effect, rules: winners.map((match) => match.rule), reasons: reasons as [PolicyReason, ...PolicyReason[]] };
}
