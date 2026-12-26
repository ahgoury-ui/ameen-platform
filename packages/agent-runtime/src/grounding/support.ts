/**
 * The citation check: whether each sentence of an answer is supported by the very passage it
 * cites. The check of the whole answer (`verifier.ts`) sees to it that no value is invented; this
 * one sees to it that a value is not told of something else. It fails closed. A sentence is
 * supported when one sentence of its passage says every word of it in the same order, without a
 * figure, a condition or a "not" left out, added or passed over. That refuses many a true
 * rewording too; what is refused is not sent, and the passage itself is quoted instead.
 */
import { foldedWords, isEmptyWord, sentencesOf, signsAsWords, termsOf } from '@ameen/knowledge';

/** One sentence of an answer and the passages it names, by number. */
export interface Claim {
  readonly text: string;
  readonly sources: readonly number[];
}

export interface Support {
  readonly heading: string;
  readonly text: string;
}

export interface Unsupported {
  readonly kind: 'uncited' | 'unknown_source' | 'unsupported';
  readonly text: string;
}

const NOT = new Set(['not', 'no', 'never', 'none', 'neither', 'nor', 'without', 'nothing', 'nobody', 'لا', 'لم', 'لن', 'ليس', 'ليست', 'ليسوا', 'غير', 'دون', 'بدون', 'بلا', 'عدم', 'الا', 'سوي']);
/** Words that make a statement hold for more, for less, at another time or under a condition. */
const TURNS = new Set(('only unless except if when until till before after than least most maximum minimum over under above below more less up all every each some any many few both either or must may might should can could will would from to by '
  + 'فقط اذا لو قبل بعد حتي منذ من الي اقل اكثر كل جميع بعض اي او يجب يمكن قد عند فوق تحت خلال').split(' '));

type Kind = 'word' | 'figure' | 'turn';
interface Token {
  readonly value: string;
  readonly kind: Kind;
}

function tokenOf(word: string): Token | undefined {
  const bare = word.length > 2 ? word.replace(/^[وف](?=لا$|لم$|لن$|ليس|غير$|من$|الي$|بعد$|قبل$|حتي$)/u, '') : word;
  if (NOT.has(bare)) return { value: 'not', kind: 'turn' };
  if (TURNS.has(bare)) return { value: bare, kind: 'turn' };
  if (/^\p{N}/u.test(word) || /^(?:percent|minus|plus|sign[a-z]+)$/.test(word)) return { value: word, kind: 'figure' };
  if (isEmptyWord(word)) return undefined;
  return { value: termsOf(word)[0] ?? word, kind: 'word' };
}

const tokensOf = (text: string): Token[] => foldedWords(signsAsWords(text)).flatMap((word) => tokenOf(word) ?? []);

/** Whether the tokens of a claim stand in a sentence from `start` on in their order, and nothing that matters was passed over between them. */
function followsFrom(claim: readonly Token[], sentence: readonly Token[], start: number): boolean {
  const own = new Set(claim.map(({ value }) => value));
  let at = start;
  for (const [index, wanted] of claim.entries()) {
    while (at < sentence.length && sentence[at]?.value !== wanted.value) {
      const passed = sentence[at] as Token;
      // Before its first word nothing is passed over; after it, a figure, a turn or a word the claim uses elsewhere would be.
      if (index > 0 && (passed.kind !== 'word' || own.has(passed.value))) return false;
      at += 1;
    }
    if (at >= sentence.length) return false;
    at += 1;
  }
  return true;
}

function says(sentence: readonly Token[], above: ReadonlySet<string>, claim: readonly Token[]): boolean {
  const held = new Set(sentence.map(({ value }) => value));
  // A word of the heading says what the sentence is about, and stands nowhere in it.
  const inSentence = claim.filter(({ value, kind }) => held.has(value) || !(kind === 'word' && above.has(value)));
  if (!inSentence.some(({ kind }) => kind !== 'turn')) return false;
  const turns = (tokens: readonly Token[]): string => tokens.filter(({ kind }) => kind === 'turn').map(({ value }) => value).sort().join();
  if (turns(inSentence) !== turns(sentence)) return false;
  return sentence.some(({ value }, start) => value === inSentence[0]?.value && followsFrom(inSentence, sentence, start));
}

const plain = (text: string): string => text.split(/\s+/u).join(' ').trim();

function isSupported(sentence: string, { heading, text }: Support): boolean {
  // Word for word: a quotation.
  if (sentencesOf(plain(text)).some((own) => own === sentence)) return true;
  const claim = tokensOf(sentence);
  const above = new Set(tokensOf(heading).map(({ value }) => value));
  return claim.length > 0 && sentencesOf(text).some((own) => says(tokensOf(own), above, claim));
}

/** What of an answer its citations do not support. Empty: every sentence stands on a passage it names. */
export function unsupportedIn(claims: readonly Claim[], passages: readonly Support[]): readonly Unsupported[] {
  return claims.flatMap(({ text, sources }): Unsupported[] => {
    if (sources.length === 0) return [{ kind: 'uncited', text }];
    const cited = sources.map((source) => passages[source]);
    if (cited.some((passage) => passage === undefined)) return [{ kind: 'unknown_source', text }];
    const sentences = sentencesOf(plain(text));
    if (sentences.length === 0) return [{ kind: 'unsupported', text }];
    return sentences.filter((sentence) => !cited.some((passage) => isSupported(sentence, passage as Support))).map((sentence) => ({ kind: 'unsupported', text: sentence }));
  });
}
