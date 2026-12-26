/**
 * How well a passage fits a question, from 0 to 1. A passage may answer from 0.5 on, and it gets
 * there only when it holds every part of the question that tells the thing asked about apart: a
 * passage about one card is no answer about another, however many words they share. And it holds
 * them together, in one paragraph or one item under its headings, not one here and another there. Above that,
 * and among passages that stay below, a rare word counts more than a common one. By meaning: how
 * near its vector is. Everything is counted over the passages the caller may see, and over nothing else.
 */
import type { Part } from '../text/asked.js';
import { earned, type Segment } from './segment.js';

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

const placeOf = (key: string, passage: number): string => `${key}#${passage}`;
/** One part of a passage, as one number. A passage has far fewer parts than this. */
const UNITS = 1000;

/** What each part of a passage earns for holding one part of a question: the best of what stands for it, held whole. */
function earnedFor({ stands }: Part, seen: readonly Seen[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const { key, segment } of seen) for (const [index, terms] of stands.entries()) {
    const lists = terms.map((term) => new Map((segment.terms.get(term) ?? []).map((posting) => [posting.passage * UNITS + posting.unit, earned(posting)])));
    for (const unit of lists[0]?.keys() ?? []) {
      const held = Math.min(...lists.map((list) => list.get(unit) ?? 0));
      if (held === 0) continue;
      // The word itself before another word for it.
      const place = placeOf(key, unit);
      best.set(place, Math.max(best.get(place) ?? 0, index === 0 ? held : held * 0.95));
    }
  }
  return best;
}

export function byWords(parts: readonly Part[], seen: readonly Seen[]): Map<string, number> {
  const all = seen.reduce((sum, { segment }) => sum + segment.units, 0);
  const scores = new Map<string, number>();
  // A question that names nothing, such as "how much is it", is about no passage.
  if (all === 0 || !parts.some(({ names }) => names)) return scores;
  const needed = parts.filter((part) => part.needed).length;
  const held = new Map<string, number>();
  let total = 0;
  for (const part of parts) {
    const places = earnedFor(part, seen);
    const weight = (Math.log(1 + (all - places.size + 0.5) / (places.size + 0.5)) + 0.5) * (part.needed ? 1 : CARRIES);
    total += weight;
    for (const [place, worth] of places) {
      scores.set(place, (scores.get(place) ?? 0) + weight * worth);
      if (part.needed) held.set(place, (held.get(place) ?? 0) + 1);
    }
  }
  const best = new Map<string, number>();
  for (const [unit, score] of scores) {
    const at = unit.lastIndexOf('#');
    const place = placeOf(unit.slice(0, at), Math.floor(Number(unit.slice(at + 1)) / UNITS));
    best.set(place, Math.max(best.get(place) ?? 0, held.get(unit) === needed ? ANSWERS + ((1 - ANSWERS) * score) / total : (LACKING * score) / total));
  }
  return best;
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
