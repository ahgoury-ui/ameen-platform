/**
 * When two questions are the same. An approved answer is given only to a question it was approved
 * for, word for word: `can I` and `can I not`, one product and another, 100 and 1000 all differ in
 * a word, and so they do not meet. Only spelling, punctuation and politeness are set aside.
 */
import { foldedWords } from './words.js';

const POLITE = new Set(['please', 'hi', 'hello', 'hey', 'thanks', 'thank', 'kindly', 'مرحبا', 'اهلا', 'السلام', 'عليكم', 'رجاء', 'شكرا']);
const POLITE_PAIRS: readonly (readonly [string, string])[] = [['من', 'فضلك'], ['لو', 'سمحت'], ['thank', 'you'], ['السلام', 'عليكم']];
const SHORT_FORMS: Readonly<Record<string, string>> = { "can't": 'can not', cannot: 'can not', "won't": 'will not', "what's": 'what is', "i'm": 'i am' };

const SIGNS: Readonly<Record<string, string>> = { '<': 'signless', '>': 'signmore', '=': 'signequal', '≤': 'signatmost', '≥': 'signatleast', '≠': 'signunequal', '±': 'signabout', '×': 'signtimes', '÷': 'signby' };

/** Signs that carry a meaning, as words: a percentage is not a plain figure, a minus is not nothing, and one currency is not another. */
export function signsAsWords(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[’ʼ‘]/g, "'").replace(/can't|cannot|won't|what's|i'm/g, (word) => SHORT_FORMS[word] as string).replace(/n't\b/g, ' not')
    .replace(/[%٪]/g, ' percent ').replace(/(^|\s)[-−](?=\p{N})/gu, '$1 minus ').replace(/[+]/g, ' plus ').replace(/[<>=≤≥≠±×÷]/g, (sign) => ` ${SIGNS[sign] as string} `).replace(/\p{Sc}/gu, (sign) => ` sign${(sign.codePointAt(0) as number).toString(36).replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] as string)} `);
}

export function questionKey(text: string): string {
  const words = foldedWords(signsAsWords(text));
  const kept: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string;
    if (POLITE_PAIRS.some(([first, second]) => word === first && words[at + 1] === second)) at += 1;
    else if (!POLITE.has(word)) kept.push(word);
  }
  return kept.join(' ');
}
