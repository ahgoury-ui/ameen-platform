/**
 * What a title or heading says of a text below it. "Fees" says it of everything. "Pool and gym"
 * names two things, and a paragraph under it that speaks of the pool is not about the gym: there a
 * thing counts only for a paragraph that names none of the others.
 */
import { foldText, termsOf } from '../text/words.js';
import { phrasesFrom, type Same } from '../text/same.js';

/** A heading that names more things than this says little about any of them. */
const MOST_THINGS = 6;
const BETWEEN = /\s*[,،/&+;؛|]\s*|\s+(?:and|or)\s+|\s+(?:او)\s+|\s+و(?=\p{L}{3})/u;

interface Thing {
  readonly terms: readonly string[];
  /** Ways to name it, by the first term of each. */
  readonly names: ReadonlyMap<string, readonly (readonly string[])[]>;
}

export interface Above {
  /** What holds for every text below. */
  readonly plain: readonly string[];
  /** Headings that name several things. */
  readonly several: readonly (readonly Thing[])[];
}

function thingsIn(part: string, same: Same): readonly Thing[] {
  const things = foldText(part).split(BETWEEN).map((one) => termsOf(one)).filter((terms) => terms.length > 0);
  if (things.length < 2) return [];
  return things.map((terms, index) => {
    // A word that all of them share tells none of them apart.
    const own = terms.filter((term) => !things.some((other, at) => at !== index && other.includes(term)));
    const names = new Map<string, (readonly string[])[]>();
    for (const way of [...own.map((term) => [term]), ...phrasesFrom(same, terms)]) if (way.length > 1 || !things.some((other, at) => at !== index && other.includes(way[0] as string))) names.set(way[0] as string, [...(names.get(way[0] as string) ?? []), way]);
    return { terms, names };
  });
}

/** `parts`: the title, or the headings one below the other. */
export function aboveOf(parts: readonly string[], same: Same): Above {
  const [plain, several]: [string[], (readonly Thing[])[]] = [[], []];
  for (const part of parts) {
    const things = thingsIn(part, same);
    if (things.length === 0) plain.push(...termsOf(part));
    else if (things.length <= MOST_THINGS) several.push(things);
  }
  return { plain: [...new Set(plain)], several };
}

/** The words of those headings that a text with these terms is about. */
export function* aboutOf({ several }: Above, terms: ReadonlySet<string>): Generator<string> {
  for (const things of several) {
    const named = things.filter(({ names }) => [...terms].some((term) => names.get(term)?.some((way) => way.every((one) => terms.has(one)))));
    for (const { terms: own } of named.length > 0 ? named : things) yield* own;
  }
}
