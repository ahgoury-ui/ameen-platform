/**
 * Which word of the documents a word with a mistake is meant to be. Only for a word the documents
 * do not have, only one letter away, and only when one word fits: a guess that could be two words
 * is no guess. The first letter stands, and short words are left as they are, because among them
 * one letter makes another word.
 */
const LONG = 6;
/** One letter in the place of another makes another word more often than one too many or too few. */
const LONGER = 8;

/** Whether one letter too many, too few, two swapped, or (`other`) one in the place of another makes the one of the other. */
function oneApart(a: string, b: string, other: boolean): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  if (a.length === b.length) {
    if (a.slice(at + 1) === b.slice(at + 1)) return other;
    return a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
  }
  return a.length > b.length ? a.slice(at + 1) === b.slice(at) : a.slice(at) === b.slice(at + 1);
}

export function nearestOf(term: string, word: string, vocabularies: Iterable<Iterable<string>>): string | undefined {
  if (word.length < LONG || !/^\p{L}+$/u.test(word)) return undefined;
  const latin = /^[a-z]+$/.test(word);
  const found = new Set<string>();
  for (const vocabulary of vocabularies) for (const known of vocabulary) {
    if (known.length < 4 || known[0] !== term[0] || !/^\p{L}+$/u.test(known)) continue;
    if (oneApart(term, known, latin && word.length >= LONGER)) found.add(known);
    if (found.size > 1) return undefined;
  }
  return [...found][0];
}
