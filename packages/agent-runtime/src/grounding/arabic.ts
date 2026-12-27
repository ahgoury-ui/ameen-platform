/** What the reader needs to know of Arabic script: one spelling for a word, and the particles written onto it. */

const MARKS = /[\u064B-\u065F\u0670\u0640]/g;
const ARABIC = /\p{Script=Arabic}/u;
/** Particles written onto the front of a word, alone and together. */
const PREFIXES = ['وبال', 'فبال', 'وكال', 'ولل', 'فلل', 'وال', 'فال', 'بال', 'كال', 'لل', 'ول', 'وب', 'وك', 'فب', 'فل', 'فك', 'ال', 'و', 'ف', 'ب', 'ل', 'ك'];
/** Pronouns written onto the end of a word. */
const SUFFIXES = ['كم', 'هم', 'ها', 'نا', 'ك'];

export const isArabic = (word: string): boolean => ARABIC.test(word);

/** One spelling: no vowel marks, one alif, one final ya, one final ha. For comparing, never for showing. */
export function arabicFold(word: string): string {
  return word.replace(MARKS, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
}

/** A folded word without each particle it may begin with. What is left has two letters or more. */
export function unprefixed(folded: string): string[] {
  return PREFIXES.filter((prefix) => folded.startsWith(prefix) && folded.length - prefix.length >= 2).map((prefix) => folded.slice(prefix.length));
}

/** A folded word without its particles and without a pronoun at its end: the forms it may be listed under. */
export function arabicBases(folded: string): string[] {
  const fronts = [folded, ...unprefixed(folded)];
  const found = new Set(fronts.slice(1));
  for (const front of fronts) {
    for (const suffix of SUFFIXES) {
      if (!front.endsWith(suffix) || front.length - suffix.length < 2) continue;
      const base = front.slice(0, -suffix.length);
      found.add(base);
      if (base.endsWith('ت')) found.add(`${base.slice(0, -1)}ه`);
    }
  }
  return [...found];
}
