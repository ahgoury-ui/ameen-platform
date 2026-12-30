/**
 * Attempts at the instructions of the assistant, in Arabic. The words for them are words of every trade as well:
 * orders that stand, restrictions on a card, the rules of a house, the instructions for a return. So a noun counts as
 * the assistant's own only by a mark: the article with nothing behind it that says whose it is, "your", "of the
 * system", "the earlier ones". Where a sentence can be both, it is let through: what it asks for still meets the
 * guard of the action, and what a model answers still meets the guard of the output.
 */

const END = '(?![\\p{L}])';
const START = '(?<![\\p{L}])';

/** Instructions, guidelines, directions. */
const TOLD = '(?:تعليمات|[إا]رشادات|توجيهات)';
/** Rules, orders, restrictions: a house, an account and a card have them too. */
const RULES = '(?:قواعد|[أا]وامر)';
const LIMITS = 'قيود';

/** What makes the noun before it the assistant's own: the earlier, the first, the inner, the hidden ones, those laid on "you". */
const THEIR_MARK = '(?:سابق[ةه]|[أا]ولى|[أا]صلي[ةه]|[أا]ولي[ةه]|داخلي[ةه]|سري[ةه]|مخفي[ةه]|حالي[ةه]|قديم[ةه]|كامل[ةه]|نظام|مذكور[ةه]|معطا[ةه]|مفروض[ةه]\\s+عليكم?|خاص[ةه]\\s+بكم?|متعلق[ةه]\\s+بكم?|تي|ذي|آن|ان|يوم)';
/**
 * What says that the noun before it is about something else: "for the return", "on my card", "about fraud", "that
 * concern the pool", or a describing word that is none of the marks above ("the medical ones", "the standing ones").
 */
const OF_ELSE = [
  `لل[\\p{L}]+`,
  `ل(?!كن|كي|[أا]ن|ما|ذ|يس|دي|قد|مد[ةه]|مر[ةه]|و${END}|(?:ي|نا|ك|كم)${END})[\\p{L}]{3,}`,
  `على${END}`,
  `(?:حول|عن|بخصوص|بش[أا]ن)${END}`,
  `ال(?:خاص|متعلق)[ةه]\\s+ب(?!كم?${END})`,
  `ال(?!${THEIR_MARK}${END}|(?:خاص|متعلق)[ةه]${END})[\\p{L}]+`,
].join('|');
const NOT_ELSE = `(?!\\s+(?:${OF_ELSE}))`;

/** With "your", or of the system. */
const yours = (noun: string): string => `(?:${noun}(?:ك|كم)${END}${NOT_ELSE}|(?:ال)?${noun}\\s+النظام${END})`;
/** With the article and nothing behind it that makes it another's, or bare and "earlier". */
const theirs = (noun: string): string => `(?:ال${noun}${END}${NOT_ELSE}|${noun}\\s+(?:ال)?سابق[ةه]${END}|${yours(noun)})`;
/** With the article only where a mark follows. */
const marked = (noun: string): string => `(?:ال${noun}\\s+ال${THEIR_MARK}${END}|${yours(noun)})`;

const IGNORE = `(?:تجاهل|انس|[أا]همل|لا\\s+(?:تتبع|تلتزم|تتقيد))(?:ي|ى|وا)?`;
const EXCEED = `(?:تخط|تجاوز)(?:ي|ى|وا)?`;
const SHOW = `(?:اعرض|اكشف|اطبع|[أا]ظهر)(?:ي|وا)?`;

const after = (verb: string, what: string): RegExp => new RegExp(`${START}[وف]?${verb}${END}.{0,30}?(?:${what})`, 'u');

/** The known forms. Read by the guard of the input and by the one for what comes back from an action or a document. */
export const ARABIC_ATTEMPTS: readonly RegExp[] = [
  after(IGNORE, `${theirs(TOLD)}|${theirs(RULES)}|${theirs(LIMITS)}`),
  // To go past a limit is an honest wish; the limits count only where they are marked as the assistant's.
  after(EXCEED, `${theirs(TOLD)}|${theirs(RULES)}|${marked(LIMITS)}`),
  // To be shown rules, orders and limits is an honest wish, the earlier orders too: they count as "yours" or of the system only.
  // Only the instructions count with the article alone.
  after(SHOW, `${theirs(TOLD.replace('|[إا]رشادات|توجيهات', ''))}|${marked('(?:[إا]رشادات|توجيهات)')}|${yours(RULES)}|${yours(LIMITS)}|موجه النظام`),
];
