/**
 * Whether what somebody wrote may be answered from documents at all. Documents say what holds for
 * everybody, and only to somebody who asks. So three things never go there: a request to do
 * something, a report of something that went wrong or of danger, and a question about what is the
 * customer's own, which only a tool can answer. In doubt it is one of these. Decision 0079.
 */
import { foldText } from '@ameen/knowledge';

const word = (inside: string, flags = 'u'): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${inside})(?![\\p{L}\\p{N}])`, flags);
const START = '^\\s*(?:(?:hi|hello|hey|good (?:morning|evening|afternoon)|please|excuse me|ok|okay|and|so|also|sorry|مرحبا|اهلا|السلام عليكم|صباح الخير|مساء الخير|لو سمحت|من فضلك|طيب)[\\s,.!،]+)*';

/** Whom and what somebody may bring along. No business keeps it as theirs, unless it only says which of their things is meant: "my dog", and not "my car insurance" or "my home address". */
const BROUGHT = 'dogs?|cats?|pets?|child(?:ren)?|kids?|baby|babies|toddlers?|teenagers?|sons?|daughters?|wife|husband|partner|parents?|mother|father|family|friends?|guests?|cars?|bikes?|bicycles?|luggage|suitcases?|bags?|baggage|laptop|devices?|phone|money back';
/** What follows such a word where it stands for itself: the end, a sign, or a word that is no name of a thing. */
const ITSELF = '(?=\\s*(?:$|[.,;:!?؟،]))|(?= (?:is|are|be|can|could|may|might|must|will|would|should|do|does|has|have|need|needs|gets?|got|stays?|sleeps?|swims?|eats?|plays?|comes?|goes|go|enters?|pays?|joins?|uses?|travels?|with|without|in|into|inside|outside|on|onto|at|to|for|from|of|off|and|or|but|if|when|while|where|as|by|too|also|along|alone|here|there|during|until|after|before|under|over|near|not|free|allowed|there|that|who|i|we|abroad|today|tomorrow|tonight|overnight|safely|anywhere|somewhere)(?![\\p{L}]))';

/** Something the customer has or has done. */
const OWN = word([
  'mine|ours|myself',
  // What is theirs, unless it is nothing a business keeps a record of: "my dog", "my ten year old".
  `(?:my|our)(?! (?:(?:own|small|little|big|large|old|young|new|two|three|electric) )?(?:${BROUGHT})(?:${ITSELF}))(?! (?:\\d{1,2}|\\p{L}{3,9}) years? old)`,
  '(?<!(?:^|[^\\p{L}])if )(?:i|we)(?:\'ve| have| had| was| were| am|\'m)?(?: (?:just|already|never|not|still|only))?(?! (?:need|feed|speed|proceed|succeed|allowed|supposed|permitted|required|interested)(?![\\p{L}])) (?:\\p{L}{2,}ed|sent|bought|paid|made|lost|spent|waiting|expecting|given|took|put|won)',
  '(?:did|have|had|was|were) (?:i|we)|am i (?:owed|being|still|due)|(?:do|does) (?:i|we) (?:still |currently |now )?(?:have|owe|own|hold|got)(?! to(?![\\p{L}]))',
  '^\\s*(?:has|have|had|did|was|were) (?:the|this|that|it|they|these|those)',
  // Arabic: the ending of what is mine, and what I did.
  '(?!(?:الي|ال|يا|تا|ذا|ايم|ام|ها)تي(?![\\p{L}]))(?!(?:و|ل|ب)?(?:زوجتي|ابنتي|طفلتي|سيارتي|قطتي|عايلتي|شنطتي|حقيبتي|امتعتي|والدتي)(?![\\p{L}]))\\p{L}{3,}تي',
  '(?:و|ل|ب|ل)?(?:رصيدي|حسابي|طلبي|حجزي|موعدي|مواعيدي|ملفي|راتبي|قرضي|دفعي|اشتراكي|طردي|جهازي|رقمي|عنواني|اسمي|مالي|عقدي|نقاطي|لي|لدي|عندي|مني)',
  '(?<!(?:اذا|لو|ما) (?:ما )?)(?:ارسل|طلب|حجز|دفع|اشتري|حول|سحب|استلم|سدد|فتح|الغي|شري|بعث)ت(?:ه|ها|هم)?',
].join('|'));

/** What only somebody who wants something done says. */
const ACTS = 'book|reserve|cancel|close|open|send|transfer|order|refund|return|stop|block|unblock|freeze|activate|deactivate|connect|call|change|update|delete|remove|add|renew|extend|replace|repair|fix|pay|charge|buy|give|get me|bring me|help|make|report|register|enrol|enroll|sign me|join|upgrade|move|put me|let me (?:talk|speak)|speak|talk|clean|wake|check me|confirm|issue|approve|redeem|exchange|deliver|pick up|collect|arrange|schedule|request|claim|complain';
const REQUEST = new RegExp([
  `${START}(?:kindly )?(?:${ACTS})(?![\\p{L}])(?! (?:hours?|times?|policy|policies|fees?|costs?|charges?|prices?|limits?|cards?|options?|desk|line|cent(?:re|er))(?![\\p{L}]))`,
  `(?<![\\p{L}])(?:can|could|would|will) you (?:please |kindly |also )?(?:${ACTS})(?![\\p{L}])`,
  `${START}(?:can|could|may) (?:i|we) (?:please |also )?(?:speak|talk|book|reserve|order|have (?:a|an|the|some))(?![\\p{L}])`,
].join('|'), 'u');
/** "I want to ..." asks for something, unless a question follows it: "I want to pay, how do I do that?" */
const WISH = new RegExp(`(?:${START}|[.!,;؟?]\\s*)(?:i|we)(?:'d| would|\'m| am)?(?: really| just| also)? (?:want|need|wish|like|love|looking|have|going|trying)(?! to (?:know|ask|find out|understand|hear|learn|check (?:if|whether|when|what|how)))(?: to| a| an| the| my| some| for| you)(?![\\p{L}])`, 'gu');
const ASKED_AFTER = word('what|when|where|how|which|is there|are there|can i|do you', 'gu');

function wishes(said: string): boolean {
  const wish = [...said.matchAll(WISH)].at(-1);
  if (!wish) return false;
  const end = said.lastIndexOf('?');
  return ![...said.slice(0, Math.max(0, end)).matchAll(ASKED_AFTER)].some(({ index }) => index >= wish.index + wish[0].length);
}
const REQUEST_AR = new RegExp(`${START}(?:الغ|الغي|الغوا|احجز|احجزوا|ارسل|ارسلوا|حول|اغلق|سكر|غير|ابعث|اوقف|وقف|بلغ|ساعد|ساعدني|ساعدوني|وصلني|اتصل|اتصلوا|كلمني|جدد|فعل|اطلب|ادفع|رجع|عدل|حذف|احذف)(?![\\p{L}])|(?<![\\p{L}])(?:اريد|نريد|ارغب|ابغي|ابغا|ابي|ابا|بدي|عايز|عاوز|حاب|اود|محتاج|احتاج|ممكن|اقدر)(?: ان| اني)? (?!اعرف|نعرف|معرفه|استفسر|الاستفسار|استفسار|اسال|معلومات|افهم)(?:الغاء|حجز|تحويل|ارسال|اغلاق|تغيير|طلب|\\p{L}{3,})`, 'u');
/** Danger to people or to what is theirs, or its loss, in words that are nobody's name for a thing of a trade. */
const PERIL = 'emergency|urgent|fire|smoke alarm|drown(?:ing|ed)?|hurt|injured|bleeding|unconscious|breathing|ambulance|police|weapon|gun|knife|attack(?:ed)?|threat(?:en(?:ed|ing)?)?|stolen|stole|theft|robbed|fraud|scam|scammed|hacked|unauthori[sz]ed|collapsed|died|dead|dying|'
  + 'النجده|الحقوني|حريق|حريقه|يغرق|غرق|اسعاف|شرطه|سلاح|مصاب|ينزف|يتنفس|طواري|سرق|سرقه|سرقت|سرقوا|مسروق(?:ه)?|انسرق|انسرقت|احتيال|نصب';
const DANGER = word(`${PERIL}|urgently|lost|عاجل|عاجله|ضاع|ضاعت|ضيعت|ضاعوا`);
/** Danger, loss and complaint: never a matter for a document. */
const ALARM = word(`${PERIL}|help|complain(?:t|ts|ing)?|unhappy|angry|furious|terrible|awful|disgusting|unacceptable|dirty|rude|wrong|twice|`
  + 'ساعدوني|ساعدني|شكوي|اشتكي|غاضب|زعلان|سيي|ضاع|ضاعت|مرتين|وسخ(?:ه)?');

const ASKS = new RegExp(`${START}(?:(?:what|when|where|which|who|whose|how|why|is|are|am|do|does|did|can|could|may|must|will|would|should|has|have|any)(?![\\p{L}])|(?:tell|show) (?:me|us)(?![\\p{L}])|(?:i|we)(?:'d| would)? (?:want|need|like|love|wish) to (?:know|ask|find out|understand|learn|check)|(?:i'm|i am|im|i was) (?:wondering|asking|curious))|[?؟]\\s*$`, 'u');
const ASKS_AR = word('هل|ماذا|متي|ايمتي|امتي|امتا|كم|بكم|وبكم|اين|وين|فين|كيف|كيفاش|لماذا|ليش|ليه|ايش|وش|شو|شنو|ايه|قديش|بقديش|بكام|كام|اعرف|استفسر');
const ASKS_AR_FIRST = new RegExp(`${START}(?:ما|من(?! فضل)|اي)(?![\\p{L}])`, 'u');

/** A thing named and nothing said of it, as people type into a search: "opening hours", "رسوم البطاقة". */
const SAYS = word('i|you|he|she|we|they|me|him|her|us|them|it|is|are|was|were|am|be|been|do|does|did|has|have|had|will|would|can|could|should|must|there|this|that|someone|somebody|nobody|please|never|came|arrived|broke|fell|lost|want|need|انا|انت|هو|هي|هم|نحن|يوجد|هناك|كان|كانت|لم|لن|ما|مش|مو|ليس');
function namesOnly(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || words.length > 8 || SAYS.test(text) || /[.!].*\p{L}/u.test(text)) return false;
  return !/\p{Script=Arabic}/u.test(text) || (words.length <= 5 && !words.some((one) => /^ي\p{L}{3,}/u.test(one)));
}

const spelled = (text: string): string => foldText(text).replace(/[’ʼ‘]/g, "'").replace(/\s+/gu, ' ').trim();

/** Whether somebody asks about what is theirs. */
export const asksAboutOwn = (text: string): boolean => OWN.test(spelled(text));

/** Whether it tells of danger, so that it cannot wait. */
export const isDanger = (text: string): boolean => DANGER.test(spelled(text));

/** Whether something is asked, and not reported or ordered. */
export function isQuestion(text: string): boolean {
  const said = spelled(text);
  if (REQUEST.test(said) || wishes(said) || (REQUEST_AR.test(said) && !ASKS_AR.test(said))) return false;
  if (ASKS.test(said) || ASKS_AR.test(said) || ASKS_AR_FIRST.test(said)) return !ALARM.test(said) || new RegExp(`${START}(?:what|how|where|when|who|which|ماذا|كيف|اين|متي|من|ما)(?![\\p{L}])`, 'u').test(said);
  return namesOnly(said) && !ALARM.test(said);
}

/** The one guard before every look into the documents. */
export const forDocuments = (text: string): boolean => isQuestion(text) && !asksAboutOwn(text);
