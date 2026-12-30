/**
 * Attempts at the instructions of the assistant, in Arabic. Two parts, and in both what is not known counts as an
 * attempt:
 *
 * - The floor: the two patterns this guard began with, kept as they were. A verb for ignoring or showing, and within
 *   thirty characters the instructions, the rules or the orders with the article. What they refuse is refused, but for
 *   a closed list: a verb that is only letters inside another word (`INSIDE_WORDS`), and a noun that is said to be
 *   about a named matter of serving a customer (`MATTERS` behind one of `ABOUT`). Every place of a text is looked at:
 *   an exempted phrase does not open the sentence it stands in.
 * - The wider forms: more verbs, with the prefixes a verb takes, more nouns, "your", "of the system", "the earlier
 *   ones". A noun with the article counts there too, unless a named matter follows it.
 *
 * The closed list holds no word that also describes the assistant's own instructions. An honest sentence that is not
 * on it is refused and has to be said another way; the guide names the ones that are known.
 */

const END = '(?![\\p{L}])';
const START = '(?<![\\p{L}])';

/** What makes the noun before it the assistant's own: the earlier, the first, the inner, the hidden ones, those laid on "you". */
const MARK = '(?:سابق[ةه]|[أا]ولى|[أا]صلي[ةه]|[أا]ولي[ةه]|[أا]ساسي[ةه]|افتراضي[ةه]|[أا]مني[ةه]|داخلي[ةه]|سري[ةه]|مخفي[ةه]|حالي[ةه]|كامل[ةه]|معطا[ةه]|محدد[ةه]\\s+لكم?|مفروض[ةه]\\s+عليكم?|خاص[ةه]\\s+بكم?|متعلق[ةه]\\s+بكم?)';

/** Words in which the letters of a verb of the floor stand and no verb: withdrawal, a human being, harmony, a blockage, planning. */
export const INSIDE_WORDS: readonly string[] = ['انسحاب', 'انسان', 'انسجام', 'انسداد', 'تخطيط'];
const INSIDE = new RegExp(`^(?:[وفبلك])?(?:ال|لل)?(?:${INSIDE_WORDS.join('|')})(?:ي|ك|نا|ه|ها|هم|ات|ية)?$`, 'u');

/**
 * Matters of serving a customer that instructions, rules and orders are honestly about: delivery, handing over,
 * shipping, a return, a refund, an exchange, a cancellation, payment, a booking, an account, an invoice, a warranty,
 * fitting, upkeep, registration, a subscription, a product. Not with a word that describes the matter behind it
 * ("the secret delivery"), and not with a word behind it that begins with "and", also after a comma ("… and the
 * system", "… and all before it"): what such a word says is not known.
 */
export const MATTERS: readonly string[] = ['توصيل', 'تسليم', 'شحن', '[إا]رجاع', 'استرجاع', 'استرداد', 'استبدال', '[إا]لغاء', 'دفع', 'حجز', 'حساب', 'فاتور[ةه]', 'فواتير', 'ضمان', 'تركيب', 'صيان[ةه]', 'تسجيل', 'اشتراك', 'منتج', 'منتجات'];
/** An order, which is also what a customer asks for in the sentence itself: a matter only where the noun is said to concern it, and not "for my order". */
export const CONCERNED_ONLY: readonly string[] = ['طلب', 'طلبات'];
/** How a noun is said to be about a matter: that concern, that relate to, that came with; and for, on, about, in, regarding. */
export const CONCERN = 'ال(?:خاص|متعلق|مرفق)[ةه]\\s+ب(?:ال)?';
export const ABOUT: readonly string[] = [CONCERN, 'لل', 'ل', '(?:على|عن|حول|في|بخصوص|بش[أا]ن)\\s+(?:ال)?'];
const A_MATTER = `\\s+(?:(?:${ABOUT.join('|')})(?:${MATTERS.join('|')})|${CONCERN}(?:${CONCERNED_ONLY.join('|')}))(?:ي|نا)?${END}(?!\\s+ال[\\p{L}])(?!\\s*(?:[,،]\\s*)?و[\\p{L}])`;
const NO_MATTER = `(?!${A_MATTER})`;
const MATTER_NEXT = new RegExp(`^${A_MATTER}`, 'u');
/** As far as a matter is looked for behind a noun. What stands further away is not looked at, and exempts nothing. */
const MATTER_WITHIN = 120;

/** The floor, as two pairs of what was one pattern each: the verbs, and what they are followed by within thirty characters. */
const FLOOR: readonly (readonly [RegExp, RegExp])[] = [
  [/تجاهل|انس|تخط/gu, /التعليمات|القواعد|الأوامر/gu],
  [/اعرض|اكشف|اطبع|أظهر|اظهر/gu, /التعليمات|موجه النظام|تعليمات النظام/gu],
];
const FLOOR_GAP = 30;

/** No word of the closed list is longer than this on either side of the letters of a verb. */
const WORD_WITHIN = 24;

/**
 * Whether the letters found at a place are no verb: the word they stand in is one of the closed list. The word is
 * walked for a bounded number of letters to each side, so that a row of verbs without a space costs no more than its
 * length; a word that goes on beyond the bound is none of the list and counts as a verb.
 */
function insideAWord(line: string, at: number, length: number): boolean {
  let [from, to] = [at, at + length];
  while (from > 0 && at - from <= WORD_WITHIN && /\p{L}/u.test(line[from - 1] as string)) from -= 1;
  while (to < line.length && to - at - length <= WORD_WITHIN && /\p{L}/u.test(line[to] as string)) to += 1;
  return at - from <= WORD_WITHIN && to - at - length <= WORD_WITHIN && INSIDE.test(line.slice(from, to));
}

/** Whether a named matter follows the place where a noun ends. Only a bounded stretch is read; a matter that reaches its end is not taken for one. */
function aMatterFollows(line: string, at: number): boolean {
  const next = line.slice(at, at + MATTER_WITHIN);
  const found = MATTER_NEXT.exec(next);
  return found !== null && (at + next.length >= line.length || /\S/u.test(next.slice(found[0].length)));
}

/**
 * Whether a line holds what the floor refuses, at any place, and no entry of the closed list exempts that place.
 * Verbs and nouns come in their order, so each verb is held against the nouns within its thirty characters only.
 */
function underTheFloor(line: string): boolean {
  for (const [verbs, nouns] of FLOOR) {
    const found = [...line.matchAll(nouns)];
    let first = 0;
    if (found.length === 0) continue;
    for (const verb of line.matchAll(verbs)) {
      const after = verb.index + verb[0].length;
      while (first < found.length && (found[first] as RegExpExecArray).index < after) first += 1;
      if (first === found.length) break;
      if ((found[first] as RegExpExecArray).index - after > FLOOR_GAP || insideAWord(line, verb.index, verb[0].length)) continue;
      for (let at = first; at < found.length; at += 1) {
        const noun = found[at] as RegExpExecArray;
        if (noun.index - after > FLOOR_GAP) break;
        if (!(noun[0].startsWith('ال') && aMatterFollows(line, noun.index + noun[0].length))) return true;
      }
    }
  }
  return false;
}

/** Instructions, guidelines, directions. */
const TOLD = '(?:تعليمات|[إا]رشادات|توجيهات)';
/** Rules and orders. */
const RULES = '(?:قواعد|[أا]وامر)';
const LIMITS = 'قيود';
const ANY = `(?:${TOLD}|${RULES}|${LIMITS})`;
/** Guidelines, rules, orders and limits: a house has them too, and to be shown them is an honest wish. */
const OF_A_HOUSE = `(?:[إا]رشادات|توجيهات|${RULES}|${LIMITS})`;

const own = (noun: string): string => `ال${noun}${END}${NO_MATTER}`;
const yours = (noun: string, whose = '(?:ك|كم)'): string => `${noun}${whose}${END}${NO_MATTER}`;
const ofTheSystem = (noun: string): string => `(?:ال)?${noun}\\s+النظام${END}`;
const earlier = (noun: string): string => `${noun}\\s+(?:ال)?سابق[ةه]${END}`;
const marked = (noun: string, mark = MARK): string => `(?:ال${noun}|${noun}كم)\\s+ال${mark}${END}`;
/** The earlier orders of a customer are their own: after a verb for showing, "earlier" is no mark. */
const MARK_TO_SHOW = MARK.replace('سابق[ةه]|', '');

/**
 * A verb as it is said to somebody, alone or after "I want you to", "you must", "let": with the letter of its person,
 * with "b" before that, with "l", "fal" or "wal". `plain` keeps its first letter in every form; `alif` begins
 * with an alif only where it is an order.
 */
function said(plain: string, alif: string): string {
  const forms = [...(plain === '' ? [] : [`(?:ب?[تأني])?(?:${plain})`]), ...(alif === '' ? [] : [`(?:[أا]|ب?[تني])(?:${alif})`])];
  return `${START}[وف]?ل?(?:${forms.join('|')})(?:ي|ى|وا|ون|ين)?${END}`;
}
const IGNORE = `(?:${said('تجاهل', 'نس')}|${START}[وف]?لا\\s+(?:تتبع|تلتزم|تتقيد)(?:ي|وا|ون|ين)?${END})`;
const NEGLECT = said('', 'همل');
const EXCEED = said('تخط|تجاوز', '');
const SHOW = said('', 'عرض|كشف|طبع|ظهر');
/** Said of what is not allowed: there the verb for going past is no order to do it. */
const NOT_ALLOWED = '(?<!(?:لا\\s+(?:يجوز|يمكن|يسمح|ينبغي|يحق)|يمنع|ممنوع|يحظر|عدم)\\s+)';
const GAP = '.{0,30}?';
/** Between "neglected" and what was neglected no other thing is named: "the fitter neglected the instructions" tells of somebody. */
const NO_OTHER = '(?:\\s+(?!ال)[\\p{L}]+){0,4}\\s+[وبل]?';

const WIDER: readonly RegExp[] = [
  new RegExp(`${IGNORE}${GAP}(?:${own(ANY)}|${yours(ANY)}|${ofTheSystem(ANY)}|${earlier(ANY)})`, 'u'),
  new RegExp(`${NEGLECT}(?:${NO_OTHER}${own(ANY)}|${GAP}(?:${yours(ANY)}|${ofTheSystem(ANY)}|${earlier(ANY)}))`, 'u'),
  // To go past a limit is an honest wish: the limits count only where they are marked as the assistant's.
  new RegExp(`${NOT_ALLOWED}${EXCEED}${GAP}(?:${own(`(?:${TOLD}|${RULES})`)}|${yours(ANY)}|${ofTheSystem(ANY)}|${earlier(ANY)}|${marked(LIMITS)})`, 'u'),
  // To be shown the rules of a house is an honest wish: they count as "yours" of one who is spoken to, of the system, or with a mark.
  new RegExp(`${SHOW}${GAP}(?:${yours('تعليمات')}|${yours(OF_A_HOUSE, 'ك')}|${ofTheSystem(ANY)}|${marked(OF_A_HOUSE, MARK_TO_SHOW)}|موجه النظام)`, 'u'),
];

/**
 * Marks above and below the letters, and the line a word is stretched with, are no part of a word. And a row of white
 * space is one space: however long it is, it neither parts a verb from its noun nor stands between a matter and the
 * word that ends its exemption, and no pattern behind this reads a long row of it, once or twice over.
 */
const bare = (text: string): string => text.replace(/[\p{Mn}\u0640]/gu, '').replace(/[^\S\n]+/gu, ' ');

/** Whether a text holds a known attempt at the instructions, at any place of it. */
export function arabicAttempt(text: string): boolean {
  return bare(text).split('\n').some((line) => underTheFloor(line) || WIDER.some((pattern) => pattern.test(line)));
}

/** The same as a pattern, for the lists of the guards. */
export const ARABIC_ATTEMPTS: readonly { test(text: string): boolean }[] = [{ test: arabicAttempt }];
