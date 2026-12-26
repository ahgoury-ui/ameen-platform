/**
 * What of a page may change without a person. Somebody agreed that new text of an address is used
 * by itself; nobody agreed to another price. So every sentence that tells a figure, an amount, a
 * time, or that something is refused, required or limited has to be the same as before, under the
 * same headings, none more and none less. Whatever else changes in the wording is used.
 */
import { unitsOf, type Passage } from '../chunk.js';
import { foldText } from '../text/words.js';
import { sentencesOf } from '../text/sentences.js';

const EN = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundreds?|thousands?|millions?|billions?|first|second|third|fourth|fifth|last|half|quarters?|thirds?|double[ds]?|twice|once|dozens?|per ?cent|percentage'
  + '|free|charge[ds]?|chargeable|costs?|fees?|prices?|paid|pay|payable|extra|surcharges?|additional|included?|includes|including|deposits?|refund(?:s|ed|able)?|penalt(?:y|ies)|fines?|discounts?|aed|usd|eur|gbp|sar|qar|kwd|bhd|omr|jod|egp|dirhams?|dollars?|euros?|pounds?|riyals?|rials?|dinars?'
  + '|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mon|tues?|wed|thu(?:rs)?|fri|sat|daily|weekly|monthly|yearly|annual(?:ly)?|hourly|days?|weeks?|weekdays?|weekends?|months?|years?|hours?|minutes?|night(?:s|ly)?|noon|midday|midnight|morning|evening|afternoon|today|tomorrow|until|till|before|after|from|since|always|anytime'
  + '|no|not|none|never|nothing|nobody|neither|nor|cannot|without|unless|except(?:ions?|ing)?|exclud(?:e|es|ed|ing)|exclusions?|only|but|however|although|if|must|shall|have to|has to|required?|requires|requirements?|mandatory|compulsory|obligatory|optional|allow(?:s|ed)?|permit(?:s|ted)?|permission|entitled|eligible|may|might|can|refus(?:e|es|ed|al)|reject(?:s|ed)?|den(?:y|ies|ied)|declined?|forbidden|prohibited|banned|barred|closed?|closes|open|opens|cancel(?:s|led|lation)?|suspended|ended|expired?|expires|stopped|discontinued|available|limit(?:s|ed)?|limits|maximum|minimum|max|min|at (?:least|most)|up to|over|under|above|below|more|less|fewer|than|valid|invalid|hardly|rarely|seldom|lapses?|void';
const AR = 'واحد|واحده|اثنان|اثنين|ثلاث|ثلاثه|اربع|اربعه|خمس|خمسه|ست|سته|سبع|سبعه|ثمان|ثماني|ثمانيه|تسع|تسعه|عشر|عشره|عشرون|عشرين|ثلاثون|ثلاثين|اربعون|اربعين|خمسون|خمسين|ستون|ستين|سبعون|سبعين|ثمانون|ثمانين|تسعون|تسعين|مايه|مييه|ميه|مايتان|مايتين|الف|الفان|الفين|الاف|مليون|نصف|ربع|ثلث|ضعف|مره|مرتان|مرتين|بالمايه|بالمييه|بالميه|اول|اولي|ثاني|ثانيه|ثالث|اخر'
  + '|مجاني|مجانيه|مجانا|رسوم|رسم|سعر|اسعار|تكلفه|تكلف|يكلف|مبلغ|دفع|يدفع|اضافي|اضافيه|يشمل|تشمل|شامل|شامله|مشمول|مشموله|استرداد|مسترده|مستردا|غرامه|خصم|عربون|درهم|درهما|دراهم|ريال|ريالا|دينار|دينارا|دنانير|دولار|دولارا|يورو|جنيه'
  + '|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر|احد|اثنين|ثلاثاء|اربعاء|خميس|جمعه|سبت|يوم|يومان|يومين|يوما|يوميا|ايام|اسبوع|اسبوعان|اسبوعين|اسابيع|اسبوعيا|شهر|شهران|شهرين|شهرا|اشهر|شهور|شهريا|سنه|سنتان|سنتين|سنوات|سنويا|عام|عاما|اعوام|ساعه|ساعتان|ساعتين|ساعات|دقيقه|دقايق|ليله|ليالي|صباحا|مساء|ظهرا|منتصف|قبل|بعد|حتي|منذ|دايما'
  + '|لا|لم|لن|ليس|ليست|غير|بدون|دون|الا|باستثناء|استثناء|يستثني|تستثني|مستثني|مستثناه|عدا|ماعدا|فقط|لكن|اذا|بشرط|شرط|شروط|يجب|يلزم|لازم|مطلوب|مطلوبه|الزامي|الزاميه|اجباري|اختياري|اختياريه|يسمح|تسمح|مسموح|مسموحه|يحق|يمكن|ممنوع|ممنوعه|يمنع|تمنع|محظور|محظوره|مرفوض|مرفوضه|يرفض|ترفض|مغلق|مغلقه|يغلق|تغلق|مفتوح|مفتوحه|يفتح|تفتح|الغاء|ملغي|ملغاه|متوقف|متوقفه|موقوف|انتهي|انتهت|متاح|متاحه|متوفر|متوفره|حد|اقصي|ادني|اقل|اكثر|فوق|تحت|صالح|صالحه|ساري|ساريه';
const WEIGHS = new RegExp(`[\\p{N}%\\p{Sc}]|(?<![\\p{L}\\p{N}])(?:(?:${EN})|(?:non|un|in|im|dis)-?\\p{L}{4,}|\\p{L}+n['’]t|(?:و|ف)?(?:ال|بال|لل|ب|ل|ك)?(?:${AR}))(?![\\p{L}\\p{N}])`, 'u');

/** Each sentence that weighs, with the headings it stands under. */
function weightyIn(passages: readonly Passage[]): ReadonlySet<string> {
  const found = new Set<string>();
  for (const { heading, text } of passages) {
    const above = foldText(heading).replace(/\s+/gu, ' ');
    if (WEIGHS.test(above)) found.add(above);
    for (const unit of unitsOf(text)) for (const sentence of sentencesOf(unit)) {
      const said = foldText(sentence).replace(/\s+/gu, ' ').trim().replace(/[.:;،؛]+$/u, '');
      if (WEIGHS.test(said)) found.add(`${above}\n${said}`);
    }
  }
  return found;
}

/** Whether two texts tell the same figures, amounts, times, conditions and refusals. */
export function weighTheSame(before: readonly Passage[], after: readonly Passage[]): boolean {
  const [was, is] = [weightyIn(before), weightyIn(after)];
  return was.size === is.size && [...was].every((one) => is.has(one));
}
