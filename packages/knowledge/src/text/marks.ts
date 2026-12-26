/**
 * What kind of thing a text tells, whatever its words: a price, a length of time, an hour, a day
 * of the week, an age, a limit, something about other countries. A question asks for one of these
 * ("how much", "how long", "متى") and only a passage that tells one can answer it. Kept in the
 * index beside the words, under names no word can have.
 */
import { foldText } from './words.js';

export const MONEY = '#money';
export const SPAN = '#span';
export const WHEN = '#when';
/** An hour of the day. */
export const CLOCK = '#clock';
export const WEEKDAY = '#weekday';
export const AGE = '#age';
export const MOST = '#most';
export const LEAST = '#least';
export const ABROAD = '#abroad';
/** Said of this country, and not of others. */
export const HERE = '#here';

const CURRENCY = 'aed|usd|eur|gbp|sar|qar|kwd|bhd|omr|jod|egp|inr|pkr|dirhams?|riyals?|rials?|dinars?|dollars?|euros?|pounds?|cents?|rupees?|درهما?|دراهم|ريالا?|ريالات|دينارا?|دنانير|دولارا?|يورو|جنيها?|فلسا?';
const NUMBER = '\\d+|half|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty|ninety|several|few|every|each|one|نصف|كل|بضعه|ثلاثه?|اربعه?|خمسه?|سته?|سبعه?|ثماني?ه?|تسعه?|عشره?|عشرون|عشرين|ثلاثون|ثلاثين';
const TIME = '(?:minute|hour|day|week|month|year|night)s?|دقيقه|دقايق|ساعه|ساعات|يوما?|ايام|اسبوعا?|اسابيع|شهرا?|اشهر|شهور|سنه|سنوات|سنين|عاما?|اعوام|ليله|ليال';
const DUAL = 'يوم(?:ان|ين|ي)|شهر(?:ان|ين|ي)|ساعت(?:ان|ين|ي)|سنت(?:ان|ين|ي)|اسبوع(?:ان|ين|ي)|دقيقت(?:ان|ين)';
export const ABROAD_WORDS = 'abroad|overseas|outside (?:the|this|my) country|international(?:ly)?|worldwide|(?:other|another|foreign|different|all) (?:countr(?:y|ies)|currenc(?:y|ies)|continents?)|outside the country|(?:ال|ب|لل)?خارج(?:يه)?(?: (?:البلد|الدوله|البلاد))?|دول(?:ه)? اخري|بلد(?:ان)? (?:اخر|اخري)|(?:ب)?عمل(?:ه|ات) (?:اخري|اجنبيه)|دولي(?:ه)?';
export const HERE_WORDS = '(?:in|inside|within|to|from|across) (?:the|this|our|my) country|domestic(?:ally)?|nationwide|locally|(?:داخل|في|ضمن) (?:هذا |هذه )?(?:البلد|الدوله|البلاد)|محليا?(?:ه)?|(?:ال)?محليه?';
export const WEEKDAYS = 'mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|weekends?|weekdays?|(?:و|ب|ل)?(?:ال)?(?:احد|اثنين|ثلاثاء|ثلاثا|اربعاء|اربعا|خميس|جمعه|سبت)';
const word = (inside: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])و?(?:${inside})(?![\\p{L}\\p{N}])`, 'u');

const span = word(`(?:${NUMBER})[\\s-]{1,2}(?:(?:working|business|full|calendar)\\s)?(?:${TIME})|${DUAL}|at once|immediately|instantly|same day|next (?:working |business )?day|فورا|في الحال`);
const weekday = word(WEEKDAYS);
const clock = word('\\d{1,2}:\\d{2}|\\d{1,2}(?:\\.\\d{2})?\\s?(?:am|pm|o\'clock)|(?:at|from|until|till|before|after|by) (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?! (?:(?:working|business|full) )?\\p{L}+s(?![\\p{L}]))|midnight|midday|noon|day and night|all (?:day|night)|around the clock|الساعه|منتصف الليل|ليلا ونهارا|صباحا|مساء|ظهرا');
const TELLS: readonly (readonly [string, readonly RegExp[]])[] = [
  [MONEY, [/\p{Sc}\s?\d|\d\s?(?:\p{Sc}|[%٪])/u, word(`\\d+\\s?(?:${CURRENCY})|(?:${CURRENCY})\\s?\\d+|\\d+ (?:percent|per cent|بالميه|في الميه)|(?<!-)free|no charge|at no cost|complimentary|مجانا?|مجاني[هة]?|بلا رسوم|(?:ب|من )?دون (?:رسوم|مقابل)`)]],
  [SPAN, [span]],
  [WEEKDAY, [weekday]],
  [CLOCK, [clock]],
  [WHEN, [span, weekday, clock]],
  [AGE, [word('(?:under|over|above|below|from|until|aged?|older than|younger than|at least)\\s(?:the age of\\s)?\\d{1,2}(?!:)|\\d{1,2}(?:st|nd|rd|th) birthday|(?:دون|فوق|تحت|سن|عمر) (?:سن |ال)?\\d{1,2}|\\d{1,2} years|\\d{1,2} (?:سنه|عاما?)')]],
  [MOST, [word('up to|at most|no more than|never more than|not more than|maximum|max|limits?|limited to|highest|longest|largest|as many as|حتي|بحد اقصي|الحد الاقصي|لا (?:ي|ت)تجاوز|اطول|اعلي|اكثر من')]],
  [LEAST, [word('at least|minimum|min|lowest|no less than|not less than|from|starting at|علي الاقل|الحد الادني|ادني|ابتداء من')]],
  [ABROAD, [word(ABROAD_WORDS)]],
  [HERE, [word(HERE_WORDS)]],
];

/** The kinds of things a text tells. */
export function marksOf(text: string): string[] {
  const folded = foldText(text);
  return TELLS.filter(([, patterns]) => patterns.some((pattern) => pattern.test(folded))).map(([mark]) => mark);
}
