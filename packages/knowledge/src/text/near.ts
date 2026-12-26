/**
 * Which word of the documents a word with a mistake is meant to be. Only for a word the documents
 * do not have, only one letter away, and only when one word fits: a guess that could be two words
 * is no guess. The first letter stands, and short words are left as they are, because among them
 * one letter makes another word.
 */
const LONG = 6;
/** One letter in the place of another makes another word more often than one too many or too few. */
const LONGER = 8;
/** The shortest word that can be meant. */
const LEAST = 4;

/** Words by their first letter and length: whatever is one letter away is in one of three lists. */
export type Vocabulary = ReadonlyMap<string, readonly string[]>;
const listOf = (first: string, length: number): string => `${first}${length}`;

export function vocabularyOf(terms: Iterable<string>): Vocabulary {
  const lists = new Map<string, string[]>();
  for (const term of terms) {
    if (term.length < LEAST || !/^\p{L}+$/u.test(term)) continue;
    const key = listOf(term[0] as string, term.length);
    const list = lists.get(key);
    if (list) list.push(term);
    else lists.set(key, [term]);
  }
  return lists;
}

/** How many words of one question are guessed, and how many words of the documents are compared for it. Above that a word is one the documents do not have. */
export const MOST_GUESSED = 8;
export const MOST_COMPARED = 200_000;

/** Whether one letter too many, too few, two swapped, or (`other`) one in the place of another makes the one of the other. */
function oneApart(a: string, b: string, other: boolean): boolean {
  if (a === b) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  if (a.length === b.length) {
    if (a.slice(at + 1) === b.slice(at + 1)) return other;
    return a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
  }
  return a.length > b.length ? a.slice(at + 1) === b.slice(at) : a.slice(at) === b.slice(at + 1);
}

/** The guesses for one question, counted. */
export class Guesses {
  readonly #made = new Map<string, string | undefined>();
  compared = 0;

  constructor(private readonly vocabularies: readonly Vocabulary[]) {}

  /** The word that `term`, the stem of `word`, is meant to be. */
  of(term: string, word: string): string | undefined {
    if (word.length < LONG || !/^\p{L}+$/u.test(word)) return undefined;
    if (!this.#made.has(term)) {
      if (this.#made.size >= MOST_GUESSED) return undefined;
      this.#made.set(term, this.#look(term, /^[a-z]+$/.test(word) && word.length >= LONGER));
    }
    return this.#made.get(term);
  }

  #look(term: string, other: boolean): string | undefined {
    const found = new Set<string>();
    for (const vocabulary of this.vocabularies) for (const length of [term.length - 1, term.length, term.length + 1]) {
      const list = vocabulary.get(listOf(term[0] as string, length)) ?? [];
      // Where not all of them can be looked at, nobody can say that only one fits.
      if (this.compared + list.length > MOST_COMPARED) return undefined;
      this.compared += list.length;
      for (const known of list) if (oneApart(term, known, other)) found.add(known);
      if (found.size > 1) return undefined;
    }
    return [...found][0];
  }
}
