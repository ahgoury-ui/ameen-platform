/**
 * The engine's own sentences: short, fixed, and the same for every industry. A pack's texts
 * (prompts, titles, disclosures) come from the pack. Other languages fall back to English.
 */
import type { Locale } from '@ameen/kernel';
import { CASE_TEXTS } from './cases/texts.js';

const TEXTS = {
  greeting: { en: 'Hello. How can I help you today?', ar: 'مرحباً. كيف يمكنني مساعدتك اليوم؟' },
  welcome: { en: 'You are welcome. Is there anything else?', ar: 'على الرحب والسعة. هل من شيء آخر؟' },
  topics: { en: 'I can help with: {list}.', ar: 'يمكنني المساعدة في: {list}.' },
  notUnderstood: { en: 'I could not tell what you need.', ar: 'لم أتمكن من معرفة ما تحتاجه.' },
  noSupport: { en: 'I found no answer to this in the information I have. A member of staff can help you.', ar: 'لم أجد إجابة عن هذا في المعلومات المتوفرة لدي. يمكن لأحد الموظفين مساعدتك.' },
  documentSays: { en: 'This is what the document “{title}” says:', ar: 'هذا ما ورد في المستند «{title}»:' },
  documentGoesOn: { en: 'The document says more on this.', ar: 'يوجد في المستند المزيد عن هذا.' },
  notAnswered: { en: 'If this does not answer your question, a member of staff can help you.', ar: 'إذا لم يُجب هذا عن سؤالك، فيمكن لأحد الموظفين مساعدتك.' },
  whichOne: { en: 'Which of these do you mean?', ar: 'أي من هذه تقصد؟' },
  noneOfThese: { en: 'If none of these fits, a member of staff can help you.', ar: 'إذا لم يناسبك أي منها، فيمكن لأحد الموظفين مساعدتك.' },
  found: { en: 'Here is what I found.', ar: 'هذا ما وجدته.' },
  cancelled: { en: 'Cancelled. Nothing was done.', ar: 'تم الإلغاء. لم يُنفَّذ شيء.' },
  nothingOpen: { en: 'There is nothing waiting for an answer.', ar: 'لا يوجد طلب بانتظار رد.' },
  confirmAsk: { en: 'Please confirm: {title}.', ar: 'يرجى التأكيد: {title}.' },
  confirmHow: { en: 'Reply yes to go ahead or no to cancel.', ar: 'أجب بنعم للمتابعة أو لا للإلغاء.' },
  declined: { en: 'It was not carried out, as you asked.', ar: 'لم يُنفَّذ الطلب بناءً على رغبتك.' },
  replaced: { en: 'The request that was waiting for your confirmation was cancelled.', ar: 'تم إلغاء الطلب الذي كان بانتظار تأكيدك.' },
  done: { en: 'Done: {title}.', ar: 'تم: {title}.' },
  unknownOutcome: {
    en: 'It is not known whether this was carried out: {title}. Please check before you try again.',
    ar: 'لا يُعرف ما إذا كان هذا الطلب قد نُفِّذ: {title}. يرجى التحقق قبل المحاولة مرة أخرى.',
  },
  interrupted: { en: 'This request was interrupted and was not completed. Nothing was changed. Please ask again.', ar: 'انقطع هذا الطلب ولم يكتمل. لم يتغير شيء. يرجى إعادة الطلب.' },
  interruptedUnknown: {
    en: 'This request was interrupted. It is not known whether everything was carried out. Please check before you try again.',
    ar: 'انقطع هذا الطلب. لا يُعرف ما إذا كان كل شيء قد نُفِّذ. يرجى التحقق قبل المحاولة مرة أخرى.',
  },
  interruptedRest: { en: 'The rest of your request was interrupted and was not completed. Please ask again.', ar: 'انقطع باقي طلبك ولم يكتمل. يرجى إعادة الطلب.' },
  notTaken: { en: 'Your message could not be taken in, and nothing was done with it. Please send it again.', ar: 'تعذر استلام رسالتك ولم يُنفَّذ بها شيء. يرجى إرسالها مرة أخرى.' },
  busy: { en: 'Your previous message is still being worked on. Please send this again in a moment.', ar: 'ما زالت رسالتك السابقة قيد المعالجة. يرجى إعادة الإرسال بعد لحظات.' },
  failed: { en: 'This could not be completed: {title}.', ar: 'تعذر إكمال الطلب: {title}.' },
  stepUp: { en: 'Please verify your identity again to continue with this: {title}.', ar: 'يرجى التحقق من هويتك مرة أخرى لمتابعة هذا الطلب: {title}.' },
  then: { en: 'Still to do after this: {list}.', ar: 'يتبقى بعد ذلك: {list}.' },
  limited: { en: 'The assistant is limited at the moment and cannot do this. Please contact a member of staff.', ar: 'المساعد يعمل حالياً بشكل محدود ولا يمكنه تنفيذ هذا الطلب. يرجى التواصل مع أحد الموظفين.' },
  stopped: { en: 'The assistant is not available at the moment. Please contact a member of staff.', ar: 'المساعد غير متاح حالياً. يرجى التواصل مع أحد الموظفين.' },
  refusedInput: { en: 'I cannot process that request.', ar: 'لا يمكنني معالجة هذا الطلب.' },
  usedUp: { en: 'The assistant cannot take new requests at the moment. What is open already can still be finished. Please contact a member of staff.', ar: 'لا يمكن للمساعد استقبال طلبات جديدة في الوقت الحالي. ما هو مفتوح بالفعل يمكن إكماله. يرجى التواصل مع أحد الموظفين.' },
  usedUpPerson: { en: 'The assistant cannot take new requests at the moment. What is open already can still be finished. If you need a member of staff, or it is urgent, say: I want to talk to a person.', ar: 'لا يمكن للمساعد استقبال طلبات جديدة في الوقت الحالي. ما هو مفتوح بالفعل يمكن إكماله. إذا كنت بحاجة إلى أحد الموظفين أو كان الأمر عاجلاً، فقل: أريد التحدث إلى موظف.' },
  notAllowed: { en: 'This is not available here: {title}.', ar: 'هذا غير متاح هنا: {title}.' },
  needTime: { en: 'Please give the full date with its year and the time of day, as year-month-day hour:minute.', ar: 'يرجى ذكر التاريخ كاملاً مع السنة والوقت بصيغة: السنة-الشهر-اليوم الساعة:الدقيقة.' },
  needDate: { en: 'Please give the full date with its year, as year-month-day.', ar: 'يرجى ذكر التاريخ كاملاً مع السنة بصيغة: السنة-الشهر-اليوم.' },
  staffCan: { en: 'A member of staff can help you with it.', ar: 'يمكن لأحد الموظفين مساعدتك في ذلك.' },
  staleConfirmation: { en: 'That confirmation is no longer open. Nothing was changed.', ar: 'هذا التأكيد لم يعد قائماً. لم يتغير شيء.' },
  earlier: { en: 'About your earlier message:', ar: 'بخصوص رسالتك السابقة:' },
  early: { en: 'Your answer arrived before the question was shown. Nothing was changed.', ar: 'وصل ردك قبل عرض السؤال. لم يتغير شيء.' },
  stillOpen: { en: 'Still waiting for your answer: {title}.', ar: 'ما زال هذا الطلب بانتظار ردك: {title}.' },
  needCurrency: { en: 'The amount has to be in {currency}.', ar: 'يجب أن يكون المبلغ بعملة {currency}.' },
  badValue: { en: 'That does not fit what is needed.', ar: 'هذه القيمة لا تناسب المطلوب.' },
  askValue: { en: 'What is the value for: {title}?', ar: 'ما القيمة المطلوبة لـ: {title}؟' },
  more: { en: 'and {count} more', ar: 'و{count} أخرى' },
  runEnded: { en: 'This has ended and will not go on: {title}.', ar: 'انتهى هذا الطلب ولن يُستكمل: {title}.' },
  runTooLate: { en: 'The time to answer is over, so this will not go on: {title}. Please ask again if you still need it.', ar: 'انتهت مهلة الرد، ولن يُستكمل هذا الطلب: {title}. يرجى إعادة الطلب إذا كنت ما زلت بحاجة إليه.' },
  runTooMany: { en: 'You have several requests open already. Please finish one of them first.', ar: 'لديك عدة طلبات مفتوحة بالفعل. يرجى إكمال أحدها أولاً.' },
  runStaff: { en: 'A member of staff has to decide on this first: {title}.', ar: 'يجب أن يبتّ أحد الموظفين في هذا الطلب أولاً: {title}.' },
  runSignIn: { en: 'Something you asked for earlier is waiting for you. To see it, please sign in the way you did then.', ar: 'هناك طلب سابق لك بانتظارك. للاطلاع عليه، يرجى تسجيل الدخول بالطريقة التي استخدمتها حينها.' },
  runTooLarge: { en: 'This cannot be started here, and nothing was changed: {title}.', ar: 'لا يمكن بدء هذا الطلب هنا، ولم يتغير شيء: {title}.' },
  runGoesOn: { en: 'This is in progress: {title}.', ar: 'هذا الطلب قيد التنفيذ: {title}.' },
  suggestion: { en: 'Something that may help:', ar: 'اقتراح قد يفيدك:' },
  heard: { en: 'I heard: “{text}”.', ar: 'سمعت: «{text}».' },
  heardBadly: { en: 'I did not hear that well. Please say it again.', ar: 'لم أسمع ذلك جيداً. يرجى إعادته.' },
  heardAgain: { en: 'I still cannot hear it well. You can write it, or ask for a person.', ar: 'ما زلت لا أسمعه جيداً. يمكنك كتابته أو طلب التحدث إلى أحد الموظفين.' },
  unclearYes: { en: 'I did not hear a clear answer, and nothing was done. Listen to the question to its end, then say “yes, confirm” or “no”.', ar: 'لم أسمع رداً واضحاً ولم يُنفَّذ شيء. استمع إلى السؤال حتى نهايته ثم قل «نعم، أؤكد» أو «لا».' },
  unclearOver: { en: 'I still did not hear a clear answer, so nothing was done and the request is closed. You can ask again, write it, or ask for a person.', ar: 'لم أسمع رداً واضحاً مرة أخرى، لذلك لم يُنفَّذ شيء وأُغلق الطلب. يمكنك إعادة الطلب أو كتابته أو طلب التحدث إلى أحد الموظفين.' },
  unclearPress: { en: 'I still did not hear a clear answer, and nothing was done. Please press a button or write your answer, or ask for a person.', ar: 'لم أسمع رداً واضحاً مرة أخرى ولم يُنفَّذ شيء. يرجى الضغط على زر أو كتابة ردك، أو طلب التحدث إلى أحد الموظفين.' },
  ...CASE_TEXTS,
} as const;

export type MessageId = keyof typeof TEXTS;

/** Every sentence of the engine in every language it has, with the places for values as they are written: fixed texts, and no evidence (`grounding/fixed.ts`). */
export const ENGINE_TEXTS: readonly string[] = Object.values(TEXTS).flatMap((text) => Object.values(text));

export function say(id: MessageId, locale: Locale, values: Readonly<Record<string, string | number>> = {}): string {
  const texts: Readonly<Record<string, string>> = TEXTS[id];
  const text = texts[locale.split('-')[0] ?? locale] ?? TEXTS[id].en;
  return text.replace(/\{(\w+)\}/g, (_whole, name: string) => String(values[name] ?? ''));
}

const YES = /^(y|yes|yep|yeah|ok|okay|confirm|confirmed|go ahead|proceed|sure|please do|do it|نعم|أجل|اجل|موافق|أوافق|اوافق|تأكيد|أكد|اكد|تمام)[.! ]*$/iu;
const NO = /^(n|no|nope|don'?t|do not|stop|decline|reject|لا|كلا|لا أوافق|لا اوافق|ارفض|أرفض)[.! ]*$/iu;
const CANCEL = /^(cancel|cancel (it|that|this)|never ?mind|forget it|stop|abort|start over|إلغاء|الغاء|ألغِ|الغ|ألغ|توقف)[.! ]*$/iu;
const GREETING = /^(hi|hello|hey|hi there|hello there|good (morning|afternoon|evening|day)|greetings|salam|salaam|as-?salam[ou]? ?alaikum|assalam[ou]? ?alaikum|مرحبا|مرحباً|أهلا|اهلا|أهلاً|السلام عليكم|صباح الخير|مساء الخير)[.!? ]*$/iu;
const THANKS = /^(thanks|thank you|thank you (very|so) much|thx|many thanks|shukran|شكرا|شكراً|شكرا لك|شكراً لك)[.! ]*$/iu;

/** Short fixed sayings, matched on the whole of a short message. They are the engine's own and belong to no pack. */
export const sayings = {
  yes: (text: string): boolean => text.length <= 40 && YES.test(text.trim()),
  no: (text: string): boolean => text.length <= 40 && NO.test(text.trim()),
  cancel: (text: string): boolean => text.length <= 40 && CANCEL.test(text.trim()),
  greeting: (text: string): boolean => text.length <= 60 && GREETING.test(text.trim()),
  thanks: (text: string): boolean => text.length <= 60 && THANKS.test(text.trim()),
};
