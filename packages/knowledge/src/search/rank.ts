/**
 * How well a passage fits a question, from 0 to 1. By words: which share of what the question is
 * about the passage holds, where a rare word counts more than a common one and a word that no
 * passage holds counts as much as the rarest. So a question the documents do not answer stays
 * low, however good its best passage is among bad ones. By meaning: how near its vector is.
 * Everything is counted over the passages the caller may see, and over nothing else.
 */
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

/** What a nearness of a model's vectors is worth: nothing at `none`, everything at `full`. Different for each model, so it is measured and set by the operator. */
export interface Nearness {
  readonly none: number;
  readonly full: number;
}

/** How much nearness decides between passages that fit equally well by their words, when nobody said what it is worth. */
const TIE = 0.02;

const placeOf = (key: string, passage: number): string => `${key}#${passage}`;

export function byWords(terms: readonly string[], seen: readonly Seen[]): Map<string, number> {
  const wanted = [...new Set(terms)];
  const all = seen.reduce((sum, { segment }) => sum + segment.content.passages.length, 0);
  const scores = new Map<string, number>();
  if (wanted.length === 0 || all === 0) return scores;
  let total = 0;
  for (const term of wanted) {
    const holding = seen.reduce((sum, { segment }) => sum + (segment.terms.get(term)?.length ?? 0), 0);
    const weight = Math.log(1 + (all - holding + 0.5) / (holding + 0.5)) + 0.5;
    total += weight;
    for (const { key, segment } of seen) {
      for (const posting of segment.terms.get(term) ?? []) {
        const place = placeOf(key, posting.passage);
        scores.set(place, (scores.get(place) ?? 0) + weight * earned(posting));
      }
    }
  }
  for (const [place, score] of scores) scores.set(place, score / total);
  return scores;
}

/** Puts both together. Without a measure for the model, nearness only decides between equals and lets nothing in by itself. */
export function together(words: ReadonlyMap<string, number>, near: ReadonlyMap<string, number>, measure: Nearness | undefined, most: number): Ranked[] {
  const ranked = [...new Set([...words.keys(), ...near.keys()])].map((place) => {
    const word = words.get(place) ?? 0;
    const cosine = near.get(place) ?? 0;
    const meaning = measure ? Math.min(1, Math.max(0, (cosine - measure.none) / (measure.full - measure.none))) : 0;
    const score = word + (1 - word) * meaning;
    const at = place.lastIndexOf('#');
    return { key: place.slice(0, at), passage: Number(place.slice(at + 1)), score, order: score + TIE * cosine };
  });
  return ranked.filter(({ score }) => score > 0).sort((a, b) => b.order - a.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.passage - b.passage)).slice(0, most)
    .map(({ key, passage, score }) => ({ key, passage, score }));
}
