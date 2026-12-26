/**
 * The citation check. What a model takes from documents is whole sentences of the passage it
 * names, in the passage's own words: it chooses, and does not word. Only the spelling is set
 * aside (capitals, vowel marks, the forms of digits and quotation marks), and what is sent is not
 * the model's copy but the passage's own sentence. So no word, figure, unit or clause can be
 * dropped, swapped or replaced on the way. Decision 0077.
 *
 * A sentence can also mislead by standing alone. It is sent with every sentence of its passage it
 * belongs together with, and it belongs together with the others unless it plainly does not.
 */
import { sentencesOf, termsOf } from '@ameen/knowledge';

/** One sentence of an answer and the passages it names, by number. */
export interface Claim {
  readonly text: string;
  readonly sources: readonly number[];
}

export interface Support {
  /** The title of the document, which is shown with the answer as its source. */
  readonly title: string;
  /** The headings the passage stands under, outermost first, as `Gold card › Fees`. */
  readonly heading?: string;
  readonly text: string;
}

export interface Unsupported {
  readonly kind: 'uncited' | 'unknown_source' | 'unsupported';
  readonly text: string;
}

/** Every word and sign in its place; only how it is spelled is set aside. */
function spelled(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/[’ʼ‘]/g, "'").replace(/[“”„«»]/g, '"').replace(/\s+/gu, ' ').trim().replace(/\s*[.!…۔]+$/u, '');
}

const plain = (text: string): string => text.split(/\s+/u).join(' ').trim();
const sentencesIn = (text: string): string[] => sentencesOf(plain(text));

/** Where a sentence stands in a passage. More than one place where the passage says it more than once. */
function placesOf(sentence: string, passage: readonly string[]): number[] {
  const wanted = spelled(sentence);
  return wanted === '' ? [] : passage.flatMap((own, index) => (spelled(own) === wanted ? [index] : []));
}

/** What of an answer its citations do not support. Empty: every sentence is one of a passage it names. */
export function unsupportedIn(claims: readonly Claim[], passages: readonly Support[]): readonly Unsupported[] {
  return claims.flatMap(({ text, sources }): Unsupported[] => {
    if (sources.length === 0) return [{ kind: 'uncited', text }];
    const cited = sources.map((source) => passages[source]);
    if (cited.some((passage) => passage === undefined)) return [{ kind: 'unknown_source', text }];
    const sentences = sentencesIn(text);
    if (sentences.length === 0) return [{ kind: 'unsupported', text }];
    return sentences.filter((sentence) => !cited.some((passage) => placesOf(sentence, sentencesIn((passage as Support).text)).length > 0)).map((sentence) => ({ kind: 'unsupported', text: sentence }));
  });
}

/** Whether a sentence is English, the one language in which it can be told here that nothing in it points elsewhere. In Arabic a pronoun is part of a word. */
const ENGLISH = /(?<![\p{L}\p{N}])(?:the|is|are|of|and|for|with|be|to|costs?)(?![\p{L}\p{N}])/iu;
/** Words that point to another sentence, or limit what one says. */
const LEANS = new Set(('it its they them their theirs this these that those he him his she her hers there here then thus therefore hence so such same other others another both either neither each former latter above below also too otherwise instead '
  + 'however but yet though although except excluding unless only not no never nor none without if when while until till after before once afterwards because one ones else even still rather additionally furthermore moreover which who whose').split(' '));
/** A sentence with fewer words of its own than this says too little to stand alone: "Fridays: closed." */
const ENOUGH_WORDS = 3;

/** Whether a sentence can be left out, or stand, without the one before it. In doubt it cannot. */
function standsAlone(sentence: string): boolean {
  if (!ENGLISH.test(sentence) || /[|:;]|(?:^|\s)- /.test(sentence) || termsOf(sentence).length < ENOUGH_WORDS) return false;
  return !(sentence.toLowerCase().match(/\p{L}+/gu) ?? []).some((word) => LEANS.has(word));
}

/** The chosen sentences with all they belong together with, in the order of the passage. */
function together(chosen: readonly number[], sentences: readonly string[]): number[] {
  const alone = sentences.map(standsAlone);
  const terms = sentences.map((sentence) => new Set(termsOf(sentence)));
  const linked = (a: number, b: number): boolean => (b === a + 1 && !(alone[a] && alone[b])) || [...(terms[a] as Set<string>)].some((term) => terms[b]?.has(term));
  const kept = new Set(chosen);
  for (const at of kept) for (let other = 0; other < sentences.length; other += 1) if (other !== at && linked(Math.min(at, other), Math.max(at, other))) kept.add(other);
  return [...kept].sort((a, b) => a - b);
}

/** A heading that says no: without it a text under it may be read as its opposite. */
const DENIES = /(?<![\p{L}\p{N}])(?:not|no|never|without|except|excluded?|exclusions?|don't|doesn't|isn't|aren't|can't|cannot|لا|لم|لن|ليس|ليست|غير|بدون|دون|باستثناء|الا|ما عدا|مستثنى|استثناءات)(?![\p{L}\p{N}])/iu;

/** A text of a passage under the headings that say what it is about, where it does not say so itself or where they deny what it seems to say. The title of its document is shown with it in any case. */
export function headed({ title, heading = '' }: Support, text: string): string {
  const said = new Set(termsOf(text));
  const path = heading.split(' › ').filter((part) => part.trim() !== '' && spelled(part) !== spelled(title));
  const above = path.length === 0 && DENIES.test(title) ? [title] : path;
  return above.some((part) => DENIES.test(part) || termsOf(part).some((term) => !said.has(term))) ? `${above.join(' › ')}:${text.startsWith('- ') ? '\n' : ' '}${text}` : text;
}

/** What is sent for claims that are supported: for each passage they name, its own sentences. */
export function quotationsOf(claims: readonly Claim[], passages: readonly Support[]): readonly Claim[] {
  return [...new Set(claims.flatMap(({ sources }) => sources))].flatMap((source) => {
    const passage = passages[source] as Support;
    const sentences = sentencesIn(passage.text);
    // Shown with its own line breaks. They are set aside for comparing only, and part the text at the same places.
    const shown = sentencesOf(passage.text.trim());
    const chosen = claims.filter(({ sources }) => sources.includes(source)).flatMap(({ text }) => sentencesIn(text)).flatMap((sentence) => placesOf(sentence, sentences));
    return chosen.length === 0 ? [] : [{ text: headed(passage, together(chosen, sentences).map((at) => shown[at] as string).reduce((all, one) => `${all}${one.startsWith('- ') ? '\n' : ' '}${one}`)), sources: [source] }];
  });
}
