/**
 * Dividing a text that is too long for one message. Nothing is cut away but the white space at the
 * cut, and a number stays with the words and signs beside it, `AED 1,250.00` and `5 January`, as
 * long as the whole length of a message has one other place to cut at. A text that has none, such as
 * a page of nothing but figures, is cut at white space between two numbers, else at any white space,
 * and a run without white space that is longer than a message is cut inside: then not between the
 * signs of one number when there is another place.
 */
const NUMBER = /\p{N}/u;
/** Digits and what stands inside a number or closes a list of them. */
const PLAIN_NUMBER = /^\p{N}[\p{N}.,:/\u066b\u066c\u060c-]*$/u;
const SPACE = /\s/u;
const ENDS_SENTENCE = /[.!?\u061f\u06d4\u2026]["')\]\u00bb\u201d]*$/u;

type Rank = 0 | 1 | 2 | 3;

function runBefore(text: string, at: number): string {
  let from = at;
  while (from > 0 && !SPACE.test(text[from - 1] as string)) from -= 1;
  return text.slice(from, at);
}
function runAfter(text: string, at: number): string {
  let to = at;
  while (to < text.length && !SPACE.test(text[to] as string)) to += 1;
  return text.slice(at, to);
}

/** How good a place this white space is to cut at: a paragraph, a line, a sentence, a space. `undefined` where a number would lose what belongs to it. */
function rankOf(text: string, from: number, to: number): Rank | undefined {
  const gap = text.slice(from, to);
  const [left, right] = [runBefore(text, from), runAfter(text, to)];
  const broken = (gap.match(/\n/g) ?? []).length;
  // A line that ends with a colon says what the next line is.
  if (broken > 0 && !/[:\uff1a]$/.test(left)) return broken > 1 ? 0 : 1;
  if (ENDS_SENTENCE.test(left) && !NUMBER.test(right) && !(NUMBER.test(left) && /^\p{Ll}/u.test(right))) return /^\p{N}+[.)]$/u.test(left) ? undefined : 2;
  return NUMBER.test(left) || NUMBER.test(right) || broken > 0 ? undefined : 3;
}

interface Place {
  /** The first part ends here, and the rest begins there. */
  readonly end: number;
  readonly next: number;
  readonly rank: Rank;
}

function placesOf(text: string, from: number, to: number): Place[] {
  const found: Place[] = [];
  const gaps = /\s+/gu;
  let start = Math.max(0, from);
  while (start > 0 && SPACE.test(text[start - 1] as string)) start -= 1;
  gaps.lastIndex = start;
  for (let gap = gaps.exec(text); gap && gap.index <= to; gap = gaps.exec(text)) {
    const next = gap.index + gap[0].length;
    const rank = gap.index === 0 || next >= text.length ? undefined : rankOf(text, gap.index, next);
    if (rank !== undefined) found.push({ end: gap.index, next, rank });
  }
  return found;
}

/** Inside a run that has no place to cut: any white space, or else between two signs, never through one. */
function forced(text: string, max: number): Place {
  const spaces = [...text.slice(0, max + 1).matchAll(/\s+/gu)].filter(({ index }) => index > 0).map(({ index, 0: gap }) => ({ end: index, next: index + gap.length, rank: 3 as const }));
  const space = spaces.findLast(({ end, next }) => PLAIN_NUMBER.test(runBefore(text, end)) && PLAIN_NUMBER.test(runAfter(text, next))) ?? spaces.at(-1);
  if (space) return space;
  const joined = (at: number): boolean => /[\uD800-\uDBFF]/.test(text[at - 1] as string) || /^[\p{M}\u200d\ufe0f]/u.test(text.slice(at, at + 2));
  let at = max;
  while (at > 1 && joined(at)) at -= 1;
  // Signs without an end that all belong to the one before are no sign of anybody's language. They are cut by length, and only never between the halves of one.
  if (at === 1 && joined(at)) at = /[\uD800-\uDBFF]/.test(text[max - 1] as string) ? max - 1 : max;
  let apart = at;
  while (apart > 1 && (joined(apart) || /[\p{N}.,\u066b\u066c]/u.test(text[apart - 1] as string) || NUMBER.test(text[apart] as string))) apart -= 1;
  const end = apart > 1 ? apart : at;
  return { end, next: end, rank: 3 };
}

/** The last place of the best kind in the later part of what fits, so that parts are neither tiny nor broken where they need not be. */
function cutBefore(text: string, max: number): Place {
  const places = placesOf(text, 0, max);
  const late = places.filter(({ end }) => end >= max / 3);
  const best = (among: readonly Place[]): Place | undefined => among.reduce<Place | undefined>((kept, one) => (!kept || one.rank <= kept.rank ? one : kept), undefined);
  return best(late) ?? best(places) ?? forced(text, max);
}

/** Parts of at most `max` characters; the last one of at most `last`, with as much of the end as fits a good place. */
export function splitText(text: string, max: number, last = max): string[] {
  let rest = text.trim();
  if (rest === '') return [];
  const tail: string[] = [];
  if (last < max && rest.length > last) {
    // The last part is taken first: what is asked stands at the end, and the buttons stand under it.
    const places = placesOf(rest, rest.length - last - 1, rest.length).filter(({ next }) => rest.length - next <= last);
    const place = places.reduce<Place | undefined>((kept, one) => (!kept || one.rank < kept.rank ? one : kept), undefined);
    if (place) {
      tail.push(rest.slice(place.next));
      rest = rest.slice(0, place.end);
    }
  }
  const parts: string[] = [];
  const most = tail.length > 0 ? max : last;
  while (rest.length > most) {
    const { end, next } = cutBefore(rest, most);
    parts.push(rest.slice(0, end));
    rest = rest.slice(next);
  }
  return [...parts, ...(rest === '' ? [] : [rest]), ...tail];
}
