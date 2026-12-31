/**
 * What two rule sets say to one past request, before limits. The conditions run through the real
 * evaluator. One that is unknown only because something was not kept may have been true, false or
 * unknown: each of these is followed, and the same condition has the same answer in both rule sets.
 * What comes out is every pair of answers that is possible; when it is one, it is certain.
 */
import { canonicalJson, type ActionDef, type AuthLevel, type PolicyDecision } from '@ameen/kernel';
import { decisionOf } from '../engine.js';
import type { LimitHit } from '../limits.js';
import { DECISION_BUDGET, applies, evaluateCondition, outcomeOf, settingsOf, type RuleMatch, type RuleOutcome, type Truth } from '../rules/evaluate.js';
import { isTimeField } from '../rules/fields.js';
import type { LoadedRuleSet } from '../rules/load.js';
import type { Condition, Rule } from '../rules/types.js';
import { fieldsOf, namedConditions, type FieldName } from './named.js';
import { readingOf, type PastRequest, type Reading } from './past.js';

/** What the action gateway adds to a decision before it is carried out. */
export type Finish = (action: Pick<ActionDef, 'access' | 'riskTier' | 'confirmation'>, decision: PolicyDecision) => PolicyDecision;

/** An answer as the customer meets it. */
export interface Answer {
  readonly effect: PolicyDecision['effect'];
  readonly secondPerson?: true;
  readonly level?: AuthLevel;
  readonly queue?: string;
  /** The rules or limits that gave it. None: no rule applied. */
  readonly by: readonly string[];
}
/** What the rules say, and what comes of it when no limit stops it. */
export interface RuleAnswer {
  readonly outcome: RuleOutcome;
  /** Only then are the limits asked. */
  readonly passes: boolean;
  readonly answer: Answer;
}
export type Pair = readonly [before: RuleAnswer, after: RuleAnswer];

/** Two answers are the same when a customer could not tell them apart. */
export const keyOf = ({ effect, secondPerson, level, queue }: Answer): string => canonicalJson([effect, secondPerson ?? false, level ?? null, queue ?? null]);

interface PreparedRule {
  readonly rule: Rule;
  /** Over what was kept. */
  readonly when: Condition;
  /** Names the condition: the same in both rule sets when it reads the same and in the same way. */
  readonly condition: string;
  /** Names the kind of rules that change nothing between them when the same ones are in both sets. */
  readonly group?: string;
}
export interface World {
  readonly loaded: LoadedRuleSet;
  readonly rules: readonly PreparedRule[];
}

function namesOf({ content }: LoadedRuleSet, rule: Rule): readonly [condition: string, whole: string] {
  const fields = fieldsOf(rule.when);
  const condition = canonicalJson([rule.when, fields.some(isTimeField) ? (content.timeZone ?? null) : null, fields.some((field) => field.startsWith('amount.')) ? (content.amount ?? null) : null] as never);
  return [condition, canonicalJson([condition, rule.effect, rule.confirmation?.dualControl ?? false, rule.requiredAuthLevel ?? null, rule.queue ?? null])];
}

/** Both rule sets, ready for any number of requests. */
export async function worldsOf(before: LoadedRuleSet, after: LoadedRuleSet, name: FieldName): Promise<readonly [World, World]> {
  const named = [before, after].map((loaded) => loaded.content.rules.map((rule) => namesOf(loaded, rule)));
  const prepare = async (loaded: LoadedRuleSet, own: number): Promise<World> => {
    const [mine = [], others] = [named[own], new Set(named[1 - own]?.map(([, whole]) => whole))];
    const conditions = await namedConditions(loaded.content, name);
    const rules = loaded.content.rules.map((rule, index): PreparedRule => {
      const [condition, whole] = mine[index] as readonly [string, string];
      // Which queue an escalation takes depends on the order of the rules, so these stand each for itself.
      const group = others.has(whole) && rule.queue === undefined ? { group: canonicalJson([rule.effect, rule.confirmation?.dualControl ?? false, rule.requiredAuthLevel ?? null]) } : {};
      return { rule, when: conditions[index] as Condition, condition, ...group };
    });
    return { loaded, rules };
  };
  return [await prepare(before, 0), await prepare(after, 1)];
}

/** Something that is not known, and what it can be. */
type Choice = readonly (Truth | 'applies' | 'not')[];
const TRUTHS: Choice = [true, false, undefined];
const EITHER: Choice = ['applies', 'not'];

interface Candidate {
  readonly rule: Rule;
  /** Absent: it applies for certain. */
  readonly choice?: string;
}

/** The rules of a set that apply or may apply. */
function candidatesOf(world: World, reading: Reading, choices: Map<string, Choice>, missed: Set<string>): Candidate[] {
  const budget = { left: DECISION_BUDGET };
  const { authLevel } = reading.request.customer;
  const found: Candidate[] = [];
  for (const { rule, when, condition, group } of world.rules) {
    reading.missed.clear();
    const truth = evaluateCondition(when, reading.facts, budget);
    const open = truth === undefined && reading.missed.size > 0;
    const levelOpen = rule.effect === 'step_up' && !reading.levelKnown && truth !== false;
    if (!open && !levelOpen) {
      if (applies(rule, truth, authLevel)) found.push({ rule });
      continue;
    }
    // Already at the highest level a rule can ask for: whatever its condition says, it does not apply.
    if (!levelOpen && !applies(rule, true, authLevel)) continue;
    for (const field of reading.missed) missed.add(field);
    const choice = group !== undefined ? `group ${group}` : levelOpen ? `level ${condition} ${rule.requiredAuthLevel ?? ''}` : `condition ${condition}`;
    choices.set(choice, group !== undefined || levelOpen ? EITHER : TRUTHS);
    found.push({ rule, choice });
  }
  return found;
}

function answerOf(decision: PolicyDecision, by: readonly string[]): Answer {
  return {
    effect: decision.effect, by,
    ...(decision.effect === 'confirm' && decision.confirmation.dualControl === true ? { secondPerson: true } : {}),
    ...(decision.effect === 'step_up' ? { level: decision.requiredAuthLevel } : {}),
    ...(decision.effect === 'escalate' && decision.queue !== undefined ? { queue: decision.queue } : {}),
  };
}

const NEVER = new Date(0).toISOString();
/** The answer when these limits stopped the request. */
export const stoppedBy = ({ loaded }: World, { outcome }: RuleAnswer, hits: readonly LimitHit[]): Answer => ((decision) => answerOf(decision, decision.reasons.flatMap(({ ruleId }) => ruleId ?? [])))(decisionOf(loaded, outcome, hits, NEVER));

/** More cases than this are not followed: then nothing is certain. */
const MOST_CASES = 512;
const MOST_REMEMBERED = 5000;

export interface Answers {
  /** Every pair that is possible, or `undefined` when there are too many cases. */
  readonly pairs: readonly Pair[] | undefined;
  /** The fields whose absence left something open. */
  readonly missed: ReadonlySet<string>;
}

/** Answers for one request after the other. Requests that are alike to the rules are worked out once. */
export function createAnswers([before, after]: readonly [World, World], finish: Finish): (readings: readonly [Reading, Reading]) => Answers {
  const known = new Map<string, readonly Pair[] | undefined>();
  const settle = (world: World, candidates: readonly Candidate[], chosen: ReadonlyMap<string, Choice[number]>, { request: { action, customer }, levelKnown }: Reading): RuleAnswer => {
    const matches = candidates.flatMap(({ rule, choice }): RuleMatch[] => {
      const value = choice === undefined ? 'applies' : chosen.get(choice);
      return value === 'applies' || (value !== 'not' && applies(rule, value, customer.authLevel)) ? [{ rule, unevaluable: false }] : [];
    });
    const outcome = outcomeOf(world.loaded.content, matches);
    const passes = outcome.effect === 'allow' || outcome.effect === 'confirm';
    const decision = decisionOf(world.loaded, outcome, [], NEVER);
    return { outcome, passes, answer: answerOf(levelKnown ? finish(action, decision) : decision, outcome.rules.map(({ id }) => id)) };
  };
  return ([first, second]) => {
    const [choices, missed] = [new Map<string, Choice>(), new Set<string>()];
    const sides = [candidatesOf(before, first, choices, missed), candidatesOf(after, second, choices, missed)] as const;
    const { action, customer } = first.request;
    const alike = JSON.stringify([sides.map((side) => side.map(({ rule, choice }) => [rule.id, choice !== undefined])), action.access, action.riskTier, action.confirmation, customer.authLevel, first.levelKnown]);
    if (!known.has(alike)) {
      if (known.size >= MOST_REMEMBERED) known.clear();
      known.set(alike, casesOf(choices)?.reduce<Pair[]>((pairs, chosen) => {
        const pair: Pair = [settle(before, sides[0], chosen, first), settle(after, sides[1], chosen, second)];
        const same = (one: Pair): boolean => one.every((side, index) => side.passes === pair[index]?.passes && keyOf(side.answer) === keyOf((pair[index] as RuleAnswer).answer));
        return pairs.some(same) ? pairs : [...pairs, pair];
      }, []));
    }
    return { pairs: known.get(alike), missed };
  };
}

/** Every way the open choices can fall together. */
function casesOf(choices: ReadonlyMap<string, Choice>): readonly ReadonlyMap<string, Choice[number]>[] | undefined {
  let cases: Map<string, Choice[number]>[] = [new Map()];
  for (const [name, values] of choices) {
    if (cases.length * values.length > MOST_CASES) return undefined;
    cases = cases.flatMap((one) => values.map((value) => new Map(one).set(name, value)));
  }
  return cases;
}

export const readBoth = (past: PastRequest, [before, after]: readonly [World, World]): readonly [Reading, Reading] => [readingOf(past, settingsOf(before.loaded.content)), readingOf(past, settingsOf(after.loaded.content))];
