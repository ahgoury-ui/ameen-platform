/** The channel's own sentences: what is said where no turn of the assistant answers. In English and Arabic, like every fixed text. */
import type { LocalizedText } from '@ameen/kernel';

const WORDS = {
  choose: { en: 'Choose', ar: 'اختر' },
  chooseHere: { en: 'Please choose:', ar: 'يرجى الاختيار:' },
  options: { en: 'Options', ar: 'الخيارات' },
  choice: { en: 'Choice', ar: 'خيار' },
  moreChoices: { en: 'More to choose from:', ar: 'خيارات أخرى:' },
  sources: { en: 'Sources:', ar: 'المصادر:' },
  onlyText: { en: 'I can read text only. What you sent was not opened. Please write your message in words.', ar: 'يمكنني قراءة النصوص فقط. لم يُفتح ما أرسلته. يرجى كتابة رسالتك بالكلمات.' },
  tooLong: { en: 'This message is too long for me to read, and nothing was done with it. Please send it in shorter parts.', ar: 'هذه الرسالة أطول من أن أقرأها ولم يُتخذ أي إجراء بشأنها. يرجى إرسالها في أجزاء أقصر.' },
  oldButton: { en: 'That button belongs to an earlier question. Nothing was done. Please answer the last message, or write what you need.', ar: 'هذا الزر يخص سؤالاً سابقاً. لم يُتخذ أي إجراء. يرجى الرد على الرسالة الأخيرة أو كتابة ما تحتاج إليه.' },
  mayBeMissing: { en: 'An earlier message to you may not have arrived.', ar: 'ربما لم تصلك رسالة سابقة منا.' },
  agree: { en: 'I agree', ar: 'أوافق' },
  decline: { en: 'I do not agree', ar: 'لا أوافق' },
  declined: { en: 'You did not agree, so I cannot help you here with what needs it. If you change your mind, send a message.', ar: 'لم توافق، ولذلك لا يمكنني مساعدتك هنا فيما يتطلب ذلك. إذا غيّرت رأيك فأرسل رسالة.' },
  consentHow: { en: 'Before I can answer I need your agreement to the text below. Press a button, or write: I agree, or: I do not agree. What you write until then waits.', ar: 'قبل أن أجيبك أحتاج إلى موافقتك على النص أدناه. اضغط زرًا أو اكتب: أوافق، أو: لا أوافق. ما تكتبه حتى ذلك الحين ينتظر.' },
  consentWaits: { en: 'Your message waits, as I still need your answer to the question above. Press one of its buttons, or write: I agree, or: I do not agree.', ar: 'رسالتك في الانتظار، فما زلت أحتاج إلى إجابتك عن السؤال أعلاه. اضغط أحد زرّيه أو اكتب: أوافق، أو: لا أوافق.' },
  signIn: { en: 'Sign in', ar: 'تسجيل الدخول' },
  signInOffer: { en: 'To go on you need to sign in. Open this page; afterwards it shows you 8 digits, which you type here. The page can be used for 10 minutes. Never pass on the page or the digits.', ar: 'للمتابعة يلزم تسجيل الدخول. افتح هذه الصفحة؛ ستعرض لك بعد ذلك 8 أرقام تكتبها هنا. تعمل الصفحة لمدة 10 دقائق. لا تشارك الصفحة أو الأرقام مع أحد.' },
  digitsWrong: { en: 'Those are not the digits the page shows. Please look again and type all 8.', ar: 'هذه ليست الأرقام المعروضة في الصفحة. يرجى التحقق وكتابة الأرقام الثمانية كلها.' },
  digitsOver: { en: 'That was wrong too often. Nobody was signed in. Ask again to get a new page.', ar: 'تكررت المحاولات الخاطئة. لم يُسجَّل دخول أحد. اطلب من جديد للحصول على صفحة جديدة.' },
  digitsLate: { en: 'Those digits cannot be used any more, and nobody was signed in. Ask again to get a new page.', ar: 'لم تعد هذه الأرقام صالحة، ولم يُسجَّل دخول أحد. اطلب من جديد للحصول على صفحة جديدة.' },
  endedMeanwhile: { en: 'Your sign-in ended before I could answer your last message. I cannot say here what became of it: please sign in and ask.', ar: 'انتهى تسجيل دخولك قبل أن أتمكن من الرد على رسالتك الأخيرة. لا يمكنني أن أقول هنا ما آلت إليه: يرجى تسجيل الدخول والسؤال.' },
  signedIn: { en: 'You are signed in here for one hour at most. Please write again what you need. To end it sooner, write: sign out', ar: 'تم تسجيل دخولك هنا لمدة ساعة على الأكثر. يرجى كتابة ما تحتاج إليه من جديد. لإنهاء ذلك قبل ذلك اكتب: تسجيل الخروج' },
  signedOut: { en: 'You are signed out here.', ar: 'تم تسجيل خروجك هنا.' },
  waits: { en: 'A message for you waits until you sign in.', ar: 'توجد رسالة بانتظارك إلى حين تسجيل الدخول.' },
} as const satisfies Record<string, LocalizedText>;

export type WordsId = keyof typeof WORDS;

export const isArabic = (locale: string): boolean => /^ar\b/i.test(locale);
export const words = (id: WordsId, locale: string): string => WORDS[id][isArabic(locale) ? 'ar' : 'en'];
const LOOKS_LIKE = /[.!،,\u200e\u200f"']/g;
/**
 * What somebody typed in answer to a consent: the very words of one of its buttons and nothing
 * beside them, in either language. `Yes` and `OK` are not among them: they can be meant for
 * something else that was said.
 */
export function consentIn(text: string): 'agree' | 'decline' | undefined {
  const plain = text.replace(LOOKS_LIKE, '').replace(/\s+/gu, ' ').trim().toLowerCase();
  return (['agree', 'decline'] as const).find((id) => Object.values(WORDS[id]).some((label) => label.toLowerCase() === plain));
}
/** Every sentence in every language, for a test that reads them. */
export const allWords = (): readonly string[] => Object.values(WORDS).flatMap(({ en, ar }) => [en, ar]);
