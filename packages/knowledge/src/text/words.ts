/**
 * Words as the search compares them. English and Arabic are brought to one spelling and lose the
 * most common endings and joined particles; every other script is compared as it is written. The
 * stemming is light on purpose: it only makes more words the same, for both sides alike.
 */
const ARABIC = /\p{Script=Arabic}/u;
const PARTICLES = ['وبال', 'فبال', 'وكال', 'ولل', 'وال', 'فال', 'بال', 'كال', 'لل', 'ال'];
const ENDINGS = ['تها', 'تنا', 'تكم', 'تهم', 'ها', 'هم', 'كم', 'نا', 'ات', 'ان', 'ون', 'ين', 'يه', 'تي', 'تك', 'وا', 'ه', 'ي', 'ك'];
const MAX_WORD = 48;

/** Words that say nothing about what is asked. */
const EMPTY = new Set(('a an the my our your his her its their i me we us you he she it they is are was were be been being am do does did done can could may might will would shall should must have has had having '
  + 'to of for in on at by with from into about as if then than and or but so not no nor yes please want wants need needs like get got give tell show know whether let let\'s there here this that these those '
  + 'what which who whom whose when where why how much many any some all each every also just only very more most other same such too up out off over under again s t re ll ve d m '
  + 'في من على الى عن مع هل ما ماذا متى اين كيف كم لماذا هذا هذه ذلك تلك هو هي هم نحن انا انت انتم كان كانت يكون تكون يوجد توجد هناك هنا لي لك له لها لنا لكم لدي لديكم عندي عندكم عندك او و ثم ان انه انها لا لم لن ليس ليست نعم قد كل بعض اي غير بين بعد قبل حتى اذا لو '
  + 'اريد ارغب ممكن يمكن يمكنني يمكنك استطيع اقدر الذي التي الذين فضلك سمحت رجاء ارجو ابغى ابي عايز بدي وش ايش شو').split(' ').map(foldWord));

/** One spelling: no accents or vowel marks, one form of each letter, digits as 0 to 9. For comparing, never for showing. */
export function foldWord(word: string): string {
  return foldText(word);
}

/** The same for a whole text. */
export function foldText(text: string): string {
  const plain = text.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640\u0653-\u0655]/g, '');
  return plain.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/[أإآٱ]/g, 'ا').replace(/[ىیئ]/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ک/g, 'ك');
}

function arabicStem(word: string): string {
  let stem = word;
  if (stem.startsWith('و') && stem.length >= 5) stem = stem.slice(1);
  const particle = PARTICLES.find((one) => stem.startsWith(one) && stem.length - one.length >= 3);
  if (particle) stem = stem.slice(particle.length);
  // With and without an article before it, so that `بعملة`, `العملة` and `عملة` meet.
  for (let twice = 0; twice < 2; twice += 1) if (/^[بل]/.test(stem) && stem.length >= 5) stem = stem.slice(1);
  // The persons of a verb, and the first letter of an order: `يفتح`, `تفتح` and `افتح` are one word.
  if (/^[يتن]\p{L}{3}|^ا\p{L}{3}$/u.test(stem)) stem = stem.slice(1);
  const ending = ENDINGS.find((one) => stem.endsWith(one) && stem.length - one.length >= 3);
  return ending ? stem.slice(0, -ending.length) : stem;
}

const undouble = (stem: string): string => (/([bdglmnprt])\1$/.test(stem) ? stem.slice(0, -1) : stem);

function englishStem(word: string): string {
  let stem = word;
  if (stem.length > 4 && stem.endsWith('ies')) stem = `${stem.slice(0, -3)}y`;
  else if (stem.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(stem)) stem = stem.slice(0, -2);
  else if (stem.length > 3 && stem.endsWith('s') && !/(?:ss|us|is)$/.test(stem)) stem = stem.slice(0, -1);
  if (stem.length > 5 && stem.endsWith('ing')) stem = undouble(stem.slice(0, -3));
  else if (stem.length > 4 && stem.endsWith('ied')) stem = `${stem.slice(0, -3)}y`;
  else if (stem.length > 4 && stem.endsWith('ed')) stem = undouble(stem.slice(0, -2));
  if (stem.length > 5 && stem.endsWith('lve')) stem = `${stem.slice(0, -2)}f`;
  // What makes a noun or an adverb of a word: `replacement`, `validity`, `withdrawal`, `departure`, `yearly`, `delivery`.
  const end = /(?:ment|ity|al|ure|ly)$/.exec(stem)?.[0].length ?? (stem.length > 7 && stem.endsWith('ery') ? 1 : 0);
  if (end > 0 && stem.length - end >= 4) stem = stem.slice(0, -end);
  return stem.length > 3 && stem.endsWith('e') ? stem.slice(0, -1) : stem;
}

function stemOf(word: string): string {
  if (ARABIC.test(word)) return arabicStem(word);
  return /^[a-z]+$/.test(word) ? englishStem(word) : word;
}

const PAIRED = /(?<!\p{L})(check|log|sign|opt|move|turn|switch)[\s-](in|out|on|off|up)(?!\p{L})/giu;

/** The words of a text in their order, as they are compared letter for letter. */
export function foldedWords(written: string): string[] {
  // A figure is the same with and without its thousands apart.
  const text = written.replace(/(?<![\p{N}.,])(\p{N}{1,3})((?:[,٬]\p{N}{3})+)(?![\p{N},٬])/gu, (_figure, first: string, rest: string) => first + rest.replace(/[,٬]/g, ''));
  // What tells two opposites apart is part of the word: `check in` is not `check out`.
  const whole = text.replace(PAIRED, '$1$2');
  // The decimal point and the colon of a time stay within a figure: `1.5` is not `15` and not `1` and `5`.
  return (whole.normalize('NFKC').match(/\p{N}+(?:[.:٫]\p{N}+)*|[\p{L}\p{M}\u0640]+/gu) ?? []).map((word) => foldWord(word.slice(0, MAX_WORD)).replace(/٫/g, '.')).filter((word) => word !== '');
}

export const isEmptyWord = (folded: string): boolean => EMPTY.has(folded);

/** What a text is about: its words without those that say nothing, each at its stem. */
export function termsOf(text: string): string[] {
  return foldedWords(text).filter((word) => !EMPTY.has(word)).map(stemOf);
}

export const stem = (folded: string): string => stemOf(folded);
/** A figure with the word before it, as one term: `plan 20` is not a plan for 20. */
export const joined = (word: string, figure: string): string => `${word}~${figure}`;

/** The figures of a text with the word on either side of them. */
export function figuresOf(text: string): string[] {
  const terms = termsOf(text);
  return terms.flatMap((term, at) => (/^\d/.test(term) ? [terms[at - 1], terms[at + 1]].flatMap((beside) => (beside === undefined ? [] : [joined(beside, term)])) : []));
}
