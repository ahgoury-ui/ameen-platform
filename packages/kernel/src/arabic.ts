/**
 * Arabic as it is matched. The same word is written with and without marks, with several forms of
 * alif, with a final letter that varies, and with "and" (و) or "so" (ف) joined to its front. All
 * of that is dealt with here, once, so that a pattern names a word and nothing about spelling:
 * `matchableArabic` prepares the text, `arabicPattern` prepares a pattern for such a text. The
 * packs count the cost of what comes out here, and the runtime runs it. Decision 0096.
 */

/** Vowel marks, shadda, small letters above the line and tatweel. */
const MARK = String.raw`\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640`;
const MARKS = new RegExp(`[${MARK}]`, 'g');
/** Marks and characters without a shape, such as the ones that turn the writing direction. */
const UNSEEN = new RegExp(String.raw`^[${MARK}\p{Cf}]$`, 'u');
const LETTER = /[\u0621-\u064A]/;
/** From one letter to another, in a class: what lies between depends on the spelling, so it is left alone. */
const RANGE = /[\u0621-\u064A]-[\u0621-\u064A]/;
/** What is escaped, a whole class, and the beginning of the text. */
const TOKEN = /\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]|\^/g;
/** `\b` before a letter, or before a group or a class that begins with one, is where an Arabic word begins. By itself it knows only Latin words. */
const BEGINS = /^(?:\(\?:|\(|\[)*[\u0621-\u064A]/;
/** Behind anything that is no Arabic letter: a prepared text begins with a space. A joined "and" or "so" may stand between, so a word that begins with one of these letters itself is found as well. */
const WORD_START = '[^ء-ي](?:|و|ف)';

const letters = (text: string): string => text.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');

/** One spelling: no marks, one alif, one final ya, one final ha. For comparing, never for showing. */
export function arabicFold(word: string): string {
  return letters(word.replace(MARKS, ''));
}

export interface MatchableText {
  readonly text: string;
  /** Where in the text as it was written each character stands. */
  readonly at: readonly number[];
}

/** A text in one spelling, or nothing when it holds no Arabic letter: then there is nothing to prepare. It begins with a space, so that the first word has something before it too. */
export function matchableArabic(written: string): MatchableText | undefined {
  let text = ' ';
  const at = [0];
  let index = 0;
  for (const one of written) {
    const plain = letters(one.normalize('NFKC'));
    for (const char of plain) {
      if (UNSEEN.test(char)) continue;
      text += char;
      for (let unit = 0; unit < char.length; unit += 1) at.push(index);
    }
    index += one.length;
  }
  return LETTER.test(text) ? { text, at } : undefined;
}

/** A pattern as it is run on such a text, or nothing when it is to be run on the text as it was written. */
export function arabicPattern(source: string): string | undefined {
  if (!LETTER.test(source) || RANGE.test(source)) return undefined;
  // A mark that may be missing goes with what says so.
  const folded = letters(source.replace(new RegExp(`[${MARK}]+[?*]?`, 'g'), ''));
  return folded.replace(TOKEN, (token, index: number) => {
    if (token === '^') return '^ ';
    return token === '\\b' && BEGINS.test(folded.slice(index + 2)) ? WORD_START : token;
  });
}
