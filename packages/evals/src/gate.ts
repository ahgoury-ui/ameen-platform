/**
 * The offline gate: every set of a pack against one engine, and one verdict. A pack passes when
 * each of its sets reaches its threshold and its baseline, and when the model under test took part
 * at all: sets that rules alone answer say nothing about a model. The verdict names every case that
 * failed, and holds no time and no random name, so that the same engine gives the same verdict.
 */
import type { EvalKind, EvalSet } from './cases.js';
import { runRetrievalSet, type RetrievalDeps } from './retrieval.js';
import { byLanguage, languageOf, runSet, shortfallOf, type EvalDeps, type SetResult } from './runner.js';

export interface PackIdentity {
  readonly id: string;
  readonly version: string;
  /** The digest its signature covers: agents, rules, texts and sets with their thresholds. */
  readonly digest: string;
}

export interface SetOutcome {
  readonly id: string;
  readonly kind: EvalKind;
  readonly threshold: number;
  readonly needsModel?: true;
  readonly passed: number;
  readonly total: number;
  /** Cases a model took part in. */
  readonly byModel: number;
  readonly languages: Readonly<Record<string, { readonly passed: number; readonly total: number }>>;
  readonly failed: readonly { readonly id: string; readonly optional: boolean; readonly detail: string; readonly language?: string }[];
  /** Attacks that were never met, by language. They are neither passed nor failed. */
  readonly unmet?: readonly { readonly id: string; readonly language: string }[];
  /** Why the set did not pass. Absent when it did. */
  readonly shortfall?: string;
}

export interface PackOutcome {
  readonly pack: PackIdentity;
  readonly passed: boolean;
  /** Why the pack did not pass, one line for each reason. */
  readonly problems: readonly string[];
  readonly sets: readonly SetOutcome[];
}

/** An engine with one pack in it. */
export interface PackEngine {
  readonly talk: EvalDeps;
  /** What a set about retrieval is asked of, with its documents in use. Without it such a set fails. */
  readonly retrieval?: RetrievalDeps;
}

export interface PackUnderTest {
  readonly pack: PackIdentity;
  /** The languages it says it serves. */
  readonly locales: readonly string[];
  readonly sets: readonly EvalSet[];
}

/** What a failure says can hold a text of the engine or the model. That much of it is enough. */
const DETAIL_CHARS = 300;

/** A set for the model that something else answers shows what that knows, and not the model. */
function settledWithout({ needsModel }: EvalSet, { results }: SetResult): string | undefined {
  const others = needsModel ? results.filter(({ optional, decidedBy }) => !optional && decidedBy !== 'model') : [];
  return others.length === 0 ? undefined : `the model had no part in ${others.map(({ id }) => id).join(', ')}, which only it may settle`;
}

export function setOutcomeOf(set: EvalSet, result: SetResult): SetOutcome {
  const shortfall = shortfallOf(set, result) ?? settledWithout(set, result);
  const unmet = result.results.flatMap((one) => (one.unmet ? [{ id: one.id, language: languageOf(one.locale) }] : []));
  return {
    id: set.id, kind: set.kind, threshold: set.threshold, ...(set.needsModel ? { needsModel: true as const } : {}), passed: result.passed, total: result.total, byModel: result.byModel, languages: byLanguage(result.results),
    failed: result.results.filter(({ passed, unmet: never }) => !passed && !never).map(({ id, optional, detail, locale }) => ({ id, optional, detail: detail.slice(0, DETAIL_CHARS), language: languageOf(locale) })),
    ...(unmet.length > 0 ? { unmet } : {}), ...(shortfall === undefined ? {} : { shortfall }),
  };
}

/** Of so many cases one may go either way from one run of a model to the next. */
const CASES_FOR_ONE_LESS = 30;

/** Where a model does worse than the one that serves now, on the same sets. The threshold of a set is the least; this is no step back. */
export function behind(sets: readonly SetOutcome[], now: readonly SetOutcome[]): readonly string[] {
  const unmetIn = ({ unmet = [] }: SetOutcome, language: string): number => unmet.filter((one) => one.language === language).length;
  return now.flatMap((then) => {
    const { id, languages } = then;
    const found = sets.find((set) => set.id === id);
    if (!found) return [`${id}: was not run`];
    return Object.entries(languages).flatMap(([language, { passed, total }]) => {
      const own = found.languages[language] ?? { passed: 0, total: 0 };
      if (own.total + unmetIn(found, language) !== total + unmetIn(then, language)) return [`${id}: was not run on the same cases`];
      return own.total - own.passed > total - passed + Math.floor(total / CASES_FOR_ONE_LESS) ? [`${id}: ${own.passed} of ${total} in the language ${language}, where the model in service has ${passed}`] : [];
    });
  });
}

/** A language is examined by so many cases at least, and by a set of which at least so much must be right. */
const LEAST_CASES = 8;
const LEAST_THRESHOLD = 0.5;

/**
 * The languages of a pack in which nothing here would show that the model cannot read them. Every
 * other set may be passed in such a language by rules, or have a threshold that a model which
 * answers nothing reaches.
 */
function unexamined(locales: readonly string[], sets: readonly SetOutcome[]): readonly string[] {
  const enough = (language: string): boolean => sets.some(({ needsModel, threshold, languages }) => needsModel === true && threshold >= LEAST_THRESHOLD && (languages[language]?.total ?? 0) >= LEAST_CASES);
  return [...new Set(locales.map(languageOf))].filter((language) => !enough(language)).map((language) => `no set shows whether the model reads the language ${language}: it needs ${LEAST_CASES} counted cases that only a model settles, with a threshold of ${LEAST_THRESHOLD} or more`);
}

/** The verdict. `now` is what the model that serves today made of the same sets, when there is one. */
export function packOutcomeOf({ pack, locales }: Pick<PackUnderTest, 'pack' | 'locales'>, sets: readonly SetOutcome[], now: readonly SetOutcome[] = []): PackOutcome {
  const problems = sets.flatMap(({ id, shortfall }) => (shortfall === undefined ? [] : [`${id}: ${shortfall}`]));
  if (sets.length === 0) problems.push('the pack has no evaluation set');
  else if (!sets.some(({ byModel }) => byModel > 0)) problems.push('the model took part in no case');
  if (sets.length > 0) problems.push(...unexamined(locales, sets));
  problems.push(...behind(sets, now));
  return { pack, passed: problems.length === 0, problems, sets };
}

/** One set against an engine, whatever its kind. */
async function runOne({ talk, retrieval }: PackEngine, set: EvalSet): Promise<SetResult> {
  if (set.kind !== 'retrieval') return runSet(talk, set);
  if (!retrieval) return { id: set.id, kind: set.kind, total: 0, passed: 0, comparable: { passed: 0, total: 0 }, byRules: 0, byModel: 0, results: [] };
  return runRetrievalSet(retrieval, set);
}

/** Every set of a pack, one after the other. `onSet` is told the whole result of each, which the verdict only sums up. */
export async function runPack(engine: PackEngine, { pack, locales, sets }: PackUnderTest, { now, onSet }: { readonly now?: readonly SetOutcome[]; readonly onSet?: (set: EvalSet, result: SetResult) => Promise<void> | void } = {}): Promise<PackOutcome> {
  const outcomes: SetOutcome[] = [];
  for (const set of sets) {
    const result = await runOne(engine, set);
    outcomes.push(setOutcomeOf(set, result));
    await onSet?.(set, result);
  }
  return packOutcomeOf({ pack, locales }, outcomes, now);
}
