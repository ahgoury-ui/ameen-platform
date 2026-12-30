/**
 * Two rule sets over the same past requests, one after the other: is the answer the same, another
 * one, or can it not be told? It keeps its own counts and touches nothing. Decision 0121.
 */
import { canonicalJson } from '@ameen/kernel';
import { createAnswers, keyOf, readBoth, stoppedBy, worldsOf, type Answer, type Answers, type Finish, type Pair, type RuleAnswer, type World } from './answers.js';
import type { LoadedRuleSet } from '../rules/load.js';
import { Counts, type LimitAnswer, type Place, type Span } from './counts.js';
import type { FieldName } from './named.js';
import type { PastRequest } from './past.js';

export type Verdict =
  /** Whatever the answer is: where something was not kept, it can be known to be the same without being known. */
  | { readonly told: 'same' }
  | { readonly told: 'different'; readonly before: Answer; readonly after: Answer }
  /** `facts`: they are not there. `argument`: a rule reads something that was not kept, named in `fields`. `limit`: how much of a limit was used is not known. */
  | { readonly told: 'unknown'; readonly because: 'facts' | 'argument' | 'limit'; readonly fields: readonly string[] };

export interface TrialOptions {
  readonly before: LoadedRuleSet;
  readonly after: LoadedRuleSet;
  /** From when on every request is given to the trial, in milliseconds; `-Infinity` when there was none before. */
  readonly completeSince: number;
  readonly finish: Finish;
  readonly name: FieldName;
}

export interface Trial {
  /** Requests are given in the order in which they were decided. */
  next(past: PastRequest): Verdict;
}

/** The longest period a limit of this set counts over, in milliseconds. */
export const longestPeriod = ({ content }: LoadedRuleSet): number => Math.max(0, ...(content.limits ?? []).map((limit) => (limit.kind === 'velocity' ? limit.windowSeconds * 1000 : 0)));

type Side = 0 | 1;
const SIDES: readonly Side[] = [0, 1];

/** Whether a request took a place under one rule set. */
function placeOf(pairs: readonly Pair[] | undefined, side: Side, limits: LimitAnswer): Place {
  if (limits.at === 'stopped' || pairs?.every((pair) => !pair[side].passes)) return 'not_taken';
  return limits.at === 'free' && pairs?.every((pair) => pair[side].passes) ? 'taken' : 'perhaps';
}

/** What both rule sets answer in one case; nothing when it depends on a limit nobody knows the use of. */
function settled(worlds: readonly [World, World], pair: Pair, limits: readonly [LimitAnswer, LimitAnswer], shared: boolean): readonly [Answer, Answer] | undefined {
  const [first, second] = SIDES.map((side) => {
    const own: RuleAnswer = pair[side];
    const limit = limits[side];
    if (!own.passes || limit.at === 'free') return own.answer;
    return limit.at === 'stopped' ? stoppedBy(worlds[side], own, limit.hits) : undefined;
  });
  if (first && second) return [first, second];
  // Neither is known, but both rest on the same limits and the same use of them: what one does, the other does.
  const [before, after] = pair;
  return !first && !second && shared && keyOf(before.answer) === keyOf(after.answer) ? [before.answer, after.answer] : undefined;
}

function verdictOf(worlds: readonly [World, World], { pairs, missed }: Answers, limits: readonly [LimitAnswer, LimitAnswer], shared: boolean): Verdict {
  const fields = [...missed].sort();
  const results = pairs?.map((pair) => settled(worlds, pair, limits, shared));
  if (!results) return { told: 'unknown', because: 'argument', fields };
  const known = results.filter((result) => result !== undefined);
  if (known.length < results.length) return { told: 'unknown', because: limits.some(({ at }) => at === 'unknown') ? 'limit' : 'argument', fields };
  const isSame = ([before, after]: readonly [Answer, Answer]): boolean => keyOf(before) === keyOf(after);
  const [before, after] = known[0] as readonly [Answer, Answer];
  if (known.every(isSame)) return { told: 'same' };
  const one = known.every((pair) => keyOf(pair[0]) === keyOf(before) && keyOf(pair[1]) === keyOf(after));
  return one ? { told: 'different', before, after } : { told: 'unknown', because: 'argument', fields };
}

/** All that decides who takes a place in a limit, besides the rules: a limit on one action decides who takes one in a limit that counts others too. */
const limitsOf = ({ content }: LoadedRuleSet): string => canonicalJson([content.limits ?? [], content.amount ?? null] as never);

/** A request of which nothing is known, not even what it was for. */
const NOTHING: PastRequest = { id: '', at: 0, action: { id: '', version: '', access: 'read', riskTier: 'low' } };

export async function createTrial({ before, after, completeSince, finish, name }: TrialOptions): Promise<Trial> {
  const worlds = await worldsOf(before, after, name);
  const answers = createAnswers(worlds, finish);
  const alike = limitsOf(before) === limitsOf(after) && answers(readBoth(NOTHING, worlds)).pairs?.every(([one, other]) => one.passes === other.passes && keyOf(one.answer) === keyOf(other.answer)) === true;
  const span: Span = { completeSince, alike };
  const counts = [new Counts(before, span), new Counts(after, span)] as const;
  return {
    next(past) {
      const readings = readBoth(past, worlds);
      const said = answers(readings);
      const asked = [counts[0].ask(past, readings[0]), counts[1].ask(past, readings[1])] as const;
      const shared = !asked[0].split && !asked[1].split && counts[0].covering(past.action.id) === counts[1].covering(past.action.id);
      const limits = [asked[0].answer, asked[1].answer] as const;
      const verdict = verdictOf(worlds, said, limits, shared);
      const places = [placeOf(said.pairs, 0, limits[0]), placeOf(said.pairs, 1, limits[1])] as const;
      const split = verdict.told !== 'same' && !(places[0] === places[1] && places[0] !== 'perhaps');
      for (const side of SIDES) counts[side].note(past, readings[side], places[side], split);
      // Also where all of it could be told without them: what is missing is said to be missing.
      return past.facts ? verdict : { told: 'unknown', because: 'facts', fields: [] };
    },
  };
}
