/**
 * Words that ask for the same thing. A group is short and general on purpose: it holds words of
 * daily speech only. What an industry or one business calls its things is said by its pack and by
 * the tenant's own change over it (`synonyms`), and is used in the same way. A name that starts
 * with `#` is a kind of thing a text tells (marks.ts).
 */
import { ABROAD, AGE, LEAST, MONEY, MOST, SPAN, WHEN } from './marks.js';
import { vocabularyOf, type Vocabulary } from './near.js';
import { termsOf } from './words.js';

const GENERAL: readonly string[] = [
  `price|cost|fee|penalty|fine|charge|rate|tariff|pay|payment|expensive|${MONEY}`, `free|complimentary|no charge|without charge|gratis|${MONEY}`,
  `hours|times|time|schedule|timetable|timing|${WHEN}`, `percentage|percent|share|proportion|${MONEY}`, `نسبة|بالمئة|${MONEY}`, `deadline|cutoff|cut off|latest|${WHEN}`, `first|earliest|${LEAST}`, `duration|length|period|${SPAN}`, `age|teenager|toddler|${AGE}`,
  `maximum|max|limit|highest|longest|largest|biggest|${MOST}`, `minimum|min|lowest|smallest|least|${LEAST}`,
  `abroad|overseas|international|internationally|foreign|worldwide|another country|other countries|${ABROAD}`,
  'yearly|annual|annually|per year|every year|each year', 'monthly|per month|every month|each month', 'daily|per day|each day|every day', 'weekly|per week|every week|each week',
  'worth|value', 'expire|expiry|expiration|expired|valid|validity|end|lapse', 'begin|start|commence', 'finish|end|over|stop', 'buy|purchase|sell|sold|sale', 'send|sent|sending', 'pay|paid|paying',
  'bring|brought|carry', 'open|opening|opened', 'close|closing|closed|shut', 'repair|fix|mend', 'weekday|weekdays|working day|working days', 'broken|damaged|damage|faulty|defect|defective', 'wet|water',
  'warranty|guarantee', 'deliver|delivery|ship|shipping|shipment', 'child|children|kid|kids|minor', 'child|teenager|toddler|baby|son|daughter', 'adult|adults|grown up|grown ups|parent|parents|guardian', 'alone|unaccompanied|by himself|by herself|with an adult',
  'car|cars|vehicle|automobile', 'phone|telephone|mobile', 'email|e mail', 'luggage|baggage|suitcase|suitcases|bags', 'store|stored|storage|keep|kept', 'allowed|allow|permitted|permit|accepted|accept|may',
  'cancel|cancelled|cancellation', 'refund|money back|reimburse|reimbursement', 'join|joining|register|registration|enrol|enroll|become a member', 'member|members|membership', 'exchange|exchanged|swap|convert', 'present|gift', 'voucher|gift card',
  'food|meal|meals|dish|dishes', 'smoke|smoking|cigarette|cigarettes', 'swim|swimming|swims', 'choose|select|pick', 'help|support|assistance', 'big|large|larger|bulky', 'small|smaller|little', 'document|documents|papers|paperwork', 'identity card|id card|identification|proof of identity',
  'early|earlier|ahead of time', 'late|later', 'participant|participants|people|attendee|attendees|places|spots', 'course|class|classes|lesson|lessons|workshop|workshops', 'furniture|shelf|shelves', 'neighbour|neighbor', 'covered|cover|covers|included|include',
  // Arabic: the forms a light stem does not bring together, and dialects beside the written language.
  `سعر|اسعار|تكلفة|تكاليف|كلفة|رسوم|رسم|ثمن|اجرة|ادفع|دفع|مصاريف|يكلف|تكلف|${MONEY}`, `مجاني|مجانا|ببلاش|بلاش|بدون مقابل|${MONEY}`, `وقت|اوقات|موعد|مواعيد|دوام|ساعات|${WHEN}`, `مدة|فترة|${SPAN}`, `عمر|سن|${AGE}`,
  `اقصى|اعلى|اطول|حد|اكثر|${MOST}`, `ادنى|اقل|${LEAST}`, `خارج|الخارج|دولي|دولية|بلد اخر|بلد ثاني|دولة اخرى|دول اخرى|خارج البلد|${ABROAD}`,
  'فتح|يفتح|تفتح|مفتوح|مفتوحة|افتتاح', 'اغلاق|يغلق|تغلق|مغلق|تسكر|يسكر|تقفل|يقفل', 'صالح|صالحة|صلاحية|ينتهي|تنتهي|انتهاء|تخلص|يخلص', 'سنوي|سنوية|كل سنة|في السنة|سنة', 'شهري|شهرية|كل شهر|في الشهر', 'يومي|يومية|كل يوم|في اليوم',
  'اصلاح|تصليح|يصلح|صيانة', 'توصيل|يوصل|توصل|توصلون|شحن|تسليم|يسلم', 'ضمان|كفالة|مضمون', 'طفل|طفلة|لطفل|لطفلي|لطفلتي|اطفال|ولد|اولاد|ابن|بنت|صغار', 'بالغ|بالغين|كبار', 'بطاقة|بطاقات|كرت|كارت|كروت', 'هدية|هدايا', 'سيارة|سيارات|عربية', 'موقف|مواقف|باركنج|باركينج|ركن', 'مبكر|مبكرا|بدري', 'متاخر|متاخرا',
  'استبدال|تستبدل|تبديل|يبدل|ابدل', 'فلوس|نقود|نقدا|كاش|مال|اموال', 'مسموح|يسمح|يجوز|ممنوع', 'سباحة|يسبح|اسبح|تسبح', 'اكل|طعام|وجبة|وجبات', 'حجز|يحجز|احجز|حجزته|احجزه|تحجزه', 'سداد|سدد|سددت|تسديد|ادفع', 'هوية|بطاقة الهوية|اثبات هوية', 'كبير|كبيرة|ضخم', 'منزل|منازل|بيت|بيوت', 'وحده|وحدها|لوحده|لحاله|مع شخص بالغ',
];

/** One phrase that a question may hold, and what stands for the same, each as the terms a passage must hold together. */
interface Phrase {
  readonly stands: readonly (readonly string[])[];
}

export interface Same {
  /** The phrases by their first term: how many terms they have, the most first, and each by its terms. */
  readonly byFirst: ReadonlyMap<string, { readonly lengths: readonly number[]; readonly phrases: ReadonlyMap<string, Phrase> }>;
  readonly terms: ReadonlySet<string>;
  readonly vocabulary: Vocabulary;
}

/** Ways to say one phrase in the other words of its words. */
const MOST_WAYS = 40;
/** Ways to say one thing, all together: a word that stands in a hundred groups asks for no more than this. */
const MOST_STANDS = 64;
const partsOf = (phrase: string): readonly string[] => (phrase.startsWith('#') ? [phrase] : termsOf(phrase));
const nameOf = (terms: readonly string[]): string => terms.join(' ');

/** The longest phrase that begins at `at`. */
export function phraseAt({ byFirst }: Same, terms: readonly string[], at: number): { readonly length: number; readonly stands: Phrase['stands'] } | undefined {
  const found = byFirst.get(terms[at] as string);
  for (const length of found?.lengths ?? []) {
    const phrase = at + length <= terms.length ? found?.phrases.get(nameOf(terms.slice(at, at + length))) : undefined;
    if (phrase) return { length, stands: phrase.stands };
  }
  return undefined;
}

/** Other ways to say what these words name, one after the other. */
export function phrasesFrom(same: Same, terms: readonly string[]): readonly (readonly string[])[] {
  const ways: (readonly string[])[] = [];
  for (let at = 0; at < terms.length; ) {
    const found = phraseAt(same, terms, at);
    ways.push(...(found?.stands ?? []).filter(([first]) => !(first as string).startsWith('#')));
    at += found?.length ?? 1;
  }
  return ways;
}

function compile(groups: readonly (readonly string[])[]): Same {
  const known = new Map<string, { phrase: readonly string[]; stands: Map<string, readonly string[]> }>();
  for (const group of groups) {
    const phrases = new Map(group.map(partsOf).filter((parts) => parts.length > 0).map((parts) => [nameOf(parts), parts] as const));
    for (const [key, phrase] of phrases) {
      const entry = known.get(key) ?? { phrase, stands: new Map([[key, phrase]]) };
      for (const [other, parts] of phrases) if (entry.stands.size < MOST_STANDS) entry.stands.set(other, parts);
      known.set(key, entry);
    }
  }
  /** A phrase in the other words of its words: a gift voucher is a voucher and a present. */
  const inOtherWords = (parts: readonly string[]): readonly (readonly string[])[] => {
    if (parts.length < 2) return [];
    let ways: (readonly string[])[] = [[]];
    for (const part of parts) {
      const others = [...(known.get(part)?.stands.values() ?? [])].flatMap((one) => (one.length === 1 && one[0] !== part && !(one[0] as string).startsWith('#') ? one : []));
      const longer: (readonly string[])[] = [];
      for (const start of ways) for (const word of [part, ...others]) if (longer.length < MOST_WAYS) longer.push([...start, word]);
      ways = longer;
    }
    return ways.slice(1);
  };
  const byFirst = new Map<string, { lengths: number[]; phrases: Map<string, Phrase> }>();
  for (const [key, { phrase, stands }] of known) {
    const first = phrase[0] as string;
    if (first.startsWith('#')) continue;
    const of = byFirst.get(first) ?? { lengths: [], phrases: new Map<string, Phrase>() };
    if (!of.lengths.includes(phrase.length)) of.lengths = [...of.lengths, phrase.length].sort((a, b) => b - a);
    const all = [...stands.values()];
    of.phrases.set(key, { stands: [...all, ...all.flatMap(inOtherWords)].slice(0, MOST_STANDS) });
    byFirst.set(first, of);
  }
  const terms = new Set([...known.values()].flatMap(({ phrase }) => phrase).filter((term) => !term.startsWith('#')));
  return { byFirst, terms, vocabulary: vocabularyOf(terms) };
}

const general = GENERAL.map((group) => group.split('|'));
const ofGeneral = compile(general);
const compiled = new WeakMap<readonly (readonly string[])[], Same>();

/** The general groups with those of a tenant. The same list is put together once. */
export function sameWith(own: readonly (readonly string[])[] | undefined): Same {
  if (!own || own.length === 0) return ofGeneral;
  let found = compiled.get(own);
  if (!found) compiled.set(own, (found = compile([...general, ...own])));
  return found;
}
