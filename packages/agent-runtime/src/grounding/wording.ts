/**
 * Wording an answer may use without the evidence holding it: function words and common vocabulary
 * that carries no figure, in English and Arabic. The lists are closed. A word that is on none of
 * them and is not in the evidence is reported.
 *
 * Deliberately absent: number words, words of quantity or frequency, units of time, money and
 * measure, names of days and months, titles before a name, words for a sign, words that compare a
 * figure with another, and the vocabulary of any one industry.
 */
import { arabicBases, arabicFold, isArabic } from './arabic.js';
import { MONTHS, WEEKDAYS } from './dates.js';

const ENGLISH = [
  // Articles, pronouns and question words.
  'a an the this that these those some any all other others such same own i me my mine myself you your yours yourself we us our ours ourselves he him his she her hers it its itself they them their theirs',
  'who whom whose which what whatever how where why when someone anyone something anything',
  // Prepositions and conjunctions.
  'of in on at to for from with without by as into onto about regarding via through during between out inside outside along across after before until since while then',
  'and or but so if because although though whether either neither nor yet also too however therefore otherwise instead meanwhile thus unless',
  // Auxiliaries, with the halves that an apostrophe leaves.
  'is are was were be been being am do does did done doing have has had having will would shall should can could may might must cannot',
  'don doesn didn isn aren wasn weren won wouldn couldn shouldn haven hasn hadn',
  // Adverbs.
  'not no yes here there now currently already still just only again soon shortly please kindly unfortunately sure certainly surely okay ok well very really quite right away back further else together directly',
  // Courtesy.
  'thank thanks welcome sorry apologies apologize apologise apology hello hi hey dear greetings regards sincerely goodbye bye glad happy pleased pleasure appreciate hope wish',
  // Common verbs.
  'see saw seen look show shown find found check verify confirm tell told say said ask answer reply respond help assist support need want like know knew known understand understood mean meant let make made',
  'get got give gave given take took taken go goes went gone come came keep kept send sent receive arrive ship deliver dispatch process complete finish start begin began begun continue stop end wait try use',
  'provide share include contain appear seem remain stay change update cancel place submit request require allow enable choose chose chosen select pick enter type write wrote written read open close view review',
  'track follow contact call message visit click tap press log sign proceed reach expect note remember consider feel think thought believe happen occur work handle manage resolve fix solve create add remove',
  'delete set reset save apply accept inform notify advise suggest recommend prefer mention describe explain clarify list display indicate record register refer relate concern match exist',
  // Generic nouns.
  'detail information info status result summary notice item thing matter issue problem error case data entry field option choice step way reason part point side page link site website',
  'customer client user team agent assistant service system order name number id reference time moment date question query feedback patience understanding attention assistance confirmation cancellation',
  'instruction guide menu topic subject copy text word language chat conversation channel application app screen button form section table response',
  // Adjectives.
  'available unavailable possible able unable ready good great fine correct wrong valid invalid new old current previous latest following main important necessary certain clear simple easy',
  'helpful useful successful success own different similar specific general relevant exact actual real true false empty missing unknown',
];

const ARABIC = [
  // Particles and pronouns.
  'في من إلى على عن مع هذا هذه ذلك تلك هنا هناك هو هي هم نحن أنا أنت أنتم التي الذي الذين ما ماذا متى أين كيف لماذا هل أن إن أو ثم لكن بل حتى إذا لو قد لقد لا لم لن ليس ليست لست نعم كما',
  'أيضا كذلك فقط الآن حاليا بعد قبل عند عندما حين بين خلال حول ضمن دون بدون غير بعض جميع أي أية إما سوف قريبا لدى لديك لديكم لدينا لك لكم لنا له لها منك منكم عليك عليكم إليك إليكم معك معكم',
  'بك بكم فيه فيها به بها عليه عليها منه منها إليه إليها يوجد توجد كان كانت يكون تكون تم تمت يتم سيتم يمكن يمكنك يمكننا يمكنكم نستطيع تستطيع يجب يرجى رجاء فضلك فضلا لقد حيث لأن كي لكي',
  // Courtesy.
  'شكرا شكر مرحبا أهلا وسهلا سهلا عزيزي عزيزتي نأسف آسف عذرا نعتذر عفوا تحياتنا تحية سلام يسعدنا يسرنا نشكرك نشكركم نود نرغب نتمنى',
  // Common verbs and their nouns.
  'نحتاج تحتاج تريد نريد أود مساعدة أساعدك نساعدك ساعد وجدنا وجدت نجد عثرنا إرسال أرسلنا أرسل استلام استلمنا وصل وصول يصل ستصل سيصل شحن توصيل تسليم تأكيد تأكد تحقق مراجعة راجع إلغاء تحديث تغيير',
  'اختيار اختر أدخل إدخال اكتب اضغط انقر زيارة تواصل اتصل اتصال انتظار انتظر متابعة تابع معرفة نعلم إعلام إخبار يظهر تظهر يبدو عرض يعرض إتمام اكتمل اكتملت إجراء معالجة',
  // Generic nouns.
  'طلب طلبات معلومات تفاصيل تفصيل حالة نتيجة نتائج إجابة جواب رد سؤال استفسار ملخص رسالة ملاحظة خيار خيارات خطوة خطوات طريقة سبب مشكلة خطأ خدمة دعم فريق عميل عملاء مساعد نظام اسم رقم مرجع رمز وقت',
  'تاريخ بيانات سجل قائمة صفحة رابط موقع شيء أمر موضوع',
  // Adjectives.
  'متاح متوفر ممكن جاهز جديد حالي سابق تالي آخر أخرى صحيح خاطئ مطلوب لازم مهم واضح ناجح نجاح مزيد أدناه',
];

const SAFE = new Set([...ENGLISH.flatMap((line) => line.split(' ')), ...ARABIC.flatMap((line) => line.split(' ')).map(arabicFold)]);

/** Words for a day: of the week, of the year, or counted from now. They state a date, so the evidence must hold them. `may` is left to the rule for names. */
const RELATIVE = 'today tomorrow yesterday tonight noon midnight اليوم غدا غد أمس الأمس البارحة الليلة بكرة';
const DAYS = new Set(
  [...WEEKDAYS.flat(), ...MONTHS.flat().map((name) => name.split(' ')[0] as string), ...RELATIVE.split(' ')]
    .flatMap((name) => [arabicFold(name), arabicFold(name).replace(/^ال(?=.{3})/u, '')])
    .filter((name) => name !== 'may'),
);

/** What an apostrophe leaves behind it: `it's`, `don't`, `we'll`. */
export const APOSTROPHE_PARTS = new Set(['s', 't', 're', 'll', 've', 'd', 'm']);

/** A word as it is compared: Arabic in one spelling, anything else as it stands. */
export const comparable = (word: string): string => (isArabic(word) ? arabicFold(word) : word);

export const isDayWord = (comparableWord: string): boolean => DAYS.has(comparableWord);

/** The words an English word may be a form of: `shipped` of `ship`, `replies` of `reply`. Three letters or more. */
function englishBases(word: string): string[] {
  const found: string[] = [];
  const push = (base: string): void => {
    if (base.length >= 3) found.push(base);
  };
  if (/ie[sd]$/.test(word)) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('es')) push(word.slice(0, -2));
  if (word.endsWith('s') && !word.endsWith('ss')) push(word.slice(0, -1));
  for (const suffix of ['ed', 'ing']) {
    if (!word.endsWith(suffix)) continue;
    const base = word.slice(0, -suffix.length);
    push(base);
    push(`${base}e`);
    if (/(.)\1$/.test(base)) push(base.slice(0, -1));
  }
  if (word.endsWith('ily')) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ly')) push(word.slice(0, -2));
  return found;
}

/** The forms a comparable word may be listed under, besides itself. */
export function basesOf(comparableWord: string): string[] {
  return isArabic(comparableWord) ? arabicBases(comparableWord) : englishBases(comparableWord);
}

/** Whether a word, lower case, is safe wording as it stands. */
export const isListed = (comparableWord: string): boolean => SAFE.has(comparableWord);

/** Whether a word, lower case, is safe wording: listed itself, or a plain form of a listed word. */
export function isSafe(word: string): boolean {
  const plain = comparable(word);
  return SAFE.has(plain) || basesOf(plain).some((base) => SAFE.has(base));
}

/** One of a noun and its plural, for comparing the two. */
export function singular(word: string): string {
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:s|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  return /[^s]s$/.test(word) ? word.slice(0, -1) : word;
}
