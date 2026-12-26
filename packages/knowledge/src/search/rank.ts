/**
 * How well a passage fits a question, from 0 to 1. A passage may answer from 0.5 on, and it gets
 * there only when it holds every part of the question that tells the thing asked about apart: a
 * passage about one card is no answer about another, however many words they share. And it holds
 * them together, in one paragraph or one item under its headings, not one here and another there.
 * Above that, and among passages that stay below, a rare word counts more than a common one. By
 * meaning: how near its vector is. Everything is counted over the passages the caller may see,
 * and over nothing else.
 */
import type { Part } from '../text/asked.js';
import { ABOVE, type Said, type Segment } from './segment.js';
import type { Work } from './work.js';

export interface Seen {
  readonly key: string;
  readonly segment: Segment;
}

export interface Ranked {
  readonly key: string;
  readonly passage: number;
  readonly score: number;
}

/**
 * What a nearness of a model's vectors is worth: nothing at `none`, everything at `full`. From `full` on a passage may answer
 * although a word of the question is not in it. Different for each model, so it is measured and set by the operator.
 */
export interface Nearness {
  readonly none: number;
  readonly full: number;
}

/** How much nearness decides between passages that fit equally well by their words, when nobody said what it is worth. */
const TIE = 0.02;
/** From here on a passage may answer. */
export const ANSWERS = 0.5;
/** What a passage gets at most that lacks a part of the question. */
const LACKING = 0.49;
/** What a word weighs that only carries the question. */
const CARRIES = 0.15;
/** What another word for the same is worth beside the word itself. */
const OTHER_WORD = 0.95;

const placeOf = (key: string, passage: number): string => `${key}#${passage}`;

/** What the places of one source earn for one part of the question: every one of them, whole passages, single parts of passages. */
interface Earned {
  whole: number;
  readonly passages: Map<number, number>;
  readonly units: Map<number, number>;
}
const raise = (into: Map<number, number>, at: number, worth: number): void => {
  if (worth > (into.get(at) ?? 0)) into.set(at, worth);
};

/** For each part of a passage in `units`, which rise, the passage it is in. */
function* passagesOf(units: Iterable<number>, firstUnit: readonly number[]): Generator<readonly [unit: number, passage: number]> {
  let passage = 0;
  for (const unit of units) {
    while ((firstUnit[passage + 1] as number) <= unit) passage += 1;
    yield [unit, passage];
  }
}

/** One way of saying it. A place earns it when it holds all of its words, itself or above it, and as much as for the least of them. */
async function earn(way: readonly Said[], { firstUnit }: Segment, times: number, into: Earned, work: Work): Promise<void> {
  const below = way.filter(({ title }) => !title);
  if (below.length === 0) into.whole = Math.max(into.whole, ABOVE * times);
  const headed = new Map<number, number>();
  for (const { headings } of below) for (const passage of headings) headed.set(passage, (headed.get(passage) ?? 0) + 1);
  for (const [passage, count] of headed) if (count === below.length) raise(into.passages, passage, ABOVE * times);
  if (way.length === 1) {
    const [{ units, worth }] = way as readonly [Said];
    for (let index = 0; index < units.length; index += 1) {
      raise(into.units, units[index] as number, (worth[index] as number) * times);
      if (work.due(1)) await work.rest();
    }
    return;
  }
  /** Of each part: how many of the words it says itself, how many of those stand nowhere above it, and the least it earns for one. */
  const parts = new Map<number, { says: number; alone: number; least: number }>();
  for (const { title, headings, units, worth } of way) {
    let [index, next] = [0, 0];
    for (const [unit, passage] of passagesOf(units, firstUnit)) {
      while (next < headings.length && (headings[next] as number) < passage) next += 1;
      const part = parts.get(unit) ?? { says: 0, alone: 0, least: 1 };
      part.says += 1;
      if (!title && headings[next] !== passage) part.alone += 1;
      part.least = Math.min(part.least, worth[index] as number);
      parts.set(unit, part);
      index += 1;
      if (work.due(1)) await work.rest();
    }
  }
  for (const [unit, passage] of passagesOf([...parts.keys()].sort((a, b) => a - b), firstUnit)) {
    const { says, alone, least } = parts.get(unit) as { says: number; alone: number; least: number };
    if ((headed.get(passage) ?? 0) + alone === below.length) raise(into.units, unit, (says === way.length ? least : ABOVE) * times);
    if (work.due(1)) await work.rest();
  }
}

/** What each source earns for one part of the question. `undefined`: that would be more work than one question may cause. */
async function earnedFor({ stands }: Part, seen: readonly Seen[], work: Work): Promise<readonly Earned[] | undefined> {
  const found: Earned[] = [];
  for (const { segment } of seen) {
    const into: Earned = { whole: 0, passages: new Map(), units: new Map() };
    found.push(into);
    for (const [index, terms] of stands.entries()) {
      const way = terms.map((term) => segment.terms.get(term));
      if (!way.every((said) => said !== undefined)) continue;
      if (!work.may(way.reduce((sum, { headings, units }) => sum + headings.length + units.length, 1))) return undefined;
      // The word itself goes before another word for it.
      await earn(way, segment, index === 0 ? 1 : OTHER_WORD, into, work);
    }
  }
  return found;
}

/** Scores of one source as they add up: what holds for all of it, for a passage, and for a part of one. */
class Sum {
  #whole = { score: 0, held: 0 };
  readonly #passages = new Map<number, { score: number; held: number }>();
  readonly #units = new Map<number, { score: number; held: number }>();

  constructor(private readonly segment: Segment) {}

  /** In how many parts of passages something is said. */
  async count({ whole, passages, units }: Earned, work: Work): Promise<number> {
    const { firstUnit } = this.segment;
    if (whole > 0) return this.segment.units;
    let count = 0;
    for (const passage of passages.keys()) count += (firstUnit[passage + 1] as number) - (firstUnit[passage] as number);
    for (const [, passage] of passagesOf(sorted(units), firstUnit)) {
      if (!passages.has(passage)) count += 1;
      if (work.due(1)) await work.rest();
    }
    return count;
  }

  async add({ whole, passages, units }: Earned, weight: number, needed: boolean, work: Work): Promise<void> {
    const more = (into: Map<number, { score: number; held: number }>, at: number, worth: number, under: number): void => {
      if (worth <= under) return;
      const now = into.get(at) ?? { score: 0, held: 0 };
      now.score += weight * (worth - under);
      if (needed && under === 0) now.held += 1;
      into.set(at, now);
    };
    this.#whole.score += weight * whole;
    if (needed && whole > 0) this.#whole.held += 1;
    for (const [passage, worth] of passages) more(this.#passages, passage, worth, whole);
    for (const [unit, passage] of passagesOf(sorted(units), this.segment.firstUnit)) {
      more(this.#units, unit, units.get(unit) as number, Math.max(whole, passages.get(passage) ?? 0));
      if (work.due(1)) await work.rest();
    }
  }

  /** The best part of each passage that holds anything. */
  async best(needed: number, total: number, into: (passage: number, score: number) => void, work: Work): Promise<void> {
    const scoreOf = (score: number, held: number): number => (held === needed ? ANSWERS + ((1 - ANSWERS) * score) / total : (LACKING * score) / total);
    const best = new Map<number, number>();
    const { score, held } = this.#whole;
    if (score > 0) for (let passage = 0; passage < this.segment.content.passages.length; passage += 1) best.set(passage, scoreOf(score, held));
    for (const [passage, own] of this.#passages) best.set(passage, scoreOf(score + own.score, held + own.held));
    for (const [unit, passage] of passagesOf(sorted(this.#units), this.segment.firstUnit)) {
      const [own, above] = [this.#units.get(unit) as { score: number; held: number }, this.#passages.get(passage) ?? { score: 0, held: 0 }];
      raise(best, passage, scoreOf(score + above.score + own.score, held + above.held + own.held));
      if (work.due(1)) await work.rest();
    }
    for (const [passage, value] of best) into(passage, value);
  }
}
const sorted = (places: ReadonlyMap<number, unknown>): readonly number[] => [...places.keys()].sort((a, b) => a - b);

export async function byWords(parts: readonly Part[], seen: readonly Seen[], work: Work): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  const all = seen.reduce((sum, { segment }) => sum + segment.units, 0);
  // A question that names nothing, such as "how much is it", is about no passage.
  if (all === 0 || !parts.some(({ names }) => names)) return scores;
  const sums = seen.map(({ segment }) => new Sum(segment));
  let total = 0;
  for (const part of parts) {
    const earned = await earnedFor(part, seen, work);
    if (!earned) return new Map();
    let places = 0;
    for (const [index, sum] of sums.entries()) places += await sum.count(earned[index] as Earned, work);
    const weight = (Math.log(1 + (all - places + 0.5) / (places + 0.5)) + 0.5) * (part.needed ? 1 : CARRIES);
    total += weight;
    for (const [index, sum] of sums.entries()) await sum.add(earned[index] as Earned, weight, part.needed, work);
  }
  const needed = parts.filter((part) => part.needed).length;
  for (const [index, { key }] of seen.entries()) await (sums[index] as Sum).best(needed, total, (passage, score) => scores.set(placeOf(key, passage), score), work);
  return scores;
}

/** Puts both together. Without a measure for the model, nearness only decides between equals and lets nothing in by itself. */
export function together(words: ReadonlyMap<string, number>, near: ReadonlyMap<string, number>, measure: Nearness | undefined, most: number): Ranked[] {
  const ranked = [...new Set([...words.keys(), ...near.keys()])].map((place) => {
    const word = words.get(place) ?? 0;
    const cosine = near.get(place) ?? 0;
    const meaning = measure ? Math.min(1, Math.max(0, (cosine - measure.none) / (measure.full - measure.none))) : 0;
    const both = word + (1 - word) * meaning;
    // A passage that lacks what was asked about stays below, unless its meaning is as near as the operator found to be the same.
    const score = word >= ANSWERS || meaning === 1 ? both : Math.min(LACKING, both);
    const at = place.lastIndexOf('#');
    return { key: place.slice(0, at), passage: Number(place.slice(at + 1)), score, order: score + TIE * cosine };
  });
  return ranked.filter(({ score }) => score > 0).sort((a, b) => b.order - a.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.passage - b.passage)).slice(0, most)
    .map(({ key, passage, score }) => ({ key, passage, score }));
}
