/** The widget's own words. Everything else that is shown comes from the server. */
import type { Place } from './types.js';
const EN = {
  title: 'Chat', close: 'Close the chat', messageLabel: 'Your message', send: 'Send', working: 'Working on it', opening: 'Opening the chat', you: 'You', assistant: 'Assistant',
  failed: 'That did not work. Please try again.', again: 'Try again', anew: 'Start a new chat', yes: 'Yes', no: 'No', confirm: 'Confirm', cancel: 'Cancel', more: 'more', sources: 'Sources', page: 'page', sheet: 'sheet', slide: 'slide', pictured: 'read from a picture',
  agree: 'I agree', decline: 'Not now', agreed: 'Thank you. Your agreement is recorded.', nothing: 'Nothing to show.', opensNew: 'opens in a new window',
  waits: 'Waiting for a person', taken: 'A person answers you', person: 'a person', notice: 'Notice',
  talk: 'Talk', endTalk: 'Stop and send', goOn: 'Go on', quiet: 'Do not read answers aloud', aloud: 'Read answers aloud', micOn: 'The microphone is on. Speak now.', hearing: 'Listening to what you said', speaking: 'Speaking',
  canTalk: 'Thank you. Press “Talk”, speak, and press it again when you have finished.', noMicrophone: 'The microphone cannot be used. Allow it in your browser, or go on in writing.', nothingHeard: 'Nothing was heard. Please try again, or write.',
  onTelephone: 'I am on the telephone', showDigits: 'Show the digits', digitsHere: 'If you have not pressed 9 in the call yet, press it first. Then press these 8 digits on your telephone. Tell them to nobody.', digitsOver: 'Those digits are no longer good.',
  digitsWarning: 'This signs you in to a call you made yourself to {number}. Whoever has the digits can ask about your account and act for you. If somebody called you, or asks you for the digits, do not go on: nobody who works here does that.',
  sayAgain: 'Please say it again.', notHeard: 'That could not be heard. Please try again, or write.', noVoice: 'Speaking is not possible at the moment. Please go on in writing.', notSpoken: 'The answer could not be read aloud. It is written above.',
};
export type Texts = Readonly<typeof EN>;

const AR: Texts = {
  title: 'محادثة', close: 'إغلاق المحادثة', messageLabel: 'رسالتك', send: 'إرسال', working: 'جارٍ العمل على طلبك', opening: 'جارٍ فتح المحادثة', you: 'أنت', assistant: 'المساعد',
  failed: 'لم ينجح ذلك. حاول مرة أخرى من فضلك.', again: 'حاول مرة أخرى', anew: 'ابدأ محادثة جديدة', yes: 'نعم', no: 'لا', confirm: 'تأكيد', cancel: 'إلغاء', more: 'أخرى', sources: 'المصادر', page: 'صفحة', sheet: 'ورقة', slide: 'شريحة', pictured: 'قُرئ من صورة',
  agree: 'أوافق', decline: 'ليس الآن', agreed: 'شكرًا لك. تم تسجيل موافقتك.', nothing: 'لا يوجد ما يُعرض.', opensNew: 'يفتح في نافذة جديدة',
  waits: 'بانتظار موظف', taken: 'يرد عليك موظف', person: 'موظف', notice: 'إشعار',
  talk: 'تحدث', endTalk: 'إنهاء وإرسال', goOn: 'تابع', quiet: 'لا تقرأ الإجابات بصوت', aloud: 'اقرأ الإجابات بصوت', micOn: 'الميكروفون يعمل. تحدث الآن.', hearing: 'جارٍ الاستماع إلى ما قلته', speaking: 'جارٍ التحدث',
  canTalk: 'شكرًا لك. اضغط «تحدث» ثم تكلم، واضغط مرة أخرى عندما تنتهي.', noMicrophone: 'لا يمكن استخدام الميكروفون. اسمح به في متصفحك أو تابع كتابةً.', nothingHeard: 'لم يُسمع شيء. حاول مرة أخرى من فضلك أو اكتب.',
  onTelephone: 'أنا على الهاتف', showDigits: 'إظهار الأرقام', digitsHere: 'إذا لم تضغط 9 في المكالمة بعد، فاضغطها أولًا. ثم اضغط هذه الأرقام الثمانية على هاتفك، ولا تخبر بها أحدًا.', digitsOver: 'لم تعد هذه الأرقام صالحة.',
  digitsWarning: 'يسجّل هذا دخولك إلى مكالمة أجريتها بنفسك مع {number}. من يملك الأرقام يمكنه السؤال عن حسابك والتصرف نيابة عنك. إذا اتصل بك أحد أو طلب منك الأرقام فلا تتابع: لا أحد من موظفينا يفعل ذلك.',
  sayAgain: 'قل ذلك مرة أخرى من فضلك.', notHeard: 'تعذّر سماع ذلك. حاول مرة أخرى من فضلك أو اكتب.', noVoice: 'التحدث غير ممكن حاليًا. تابع كتابةً من فضلك.', notSpoken: 'تعذّرت قراءة الإجابة بصوت. الإجابة مكتوبة أعلاه.',
};

const languageOf = (locale: string): string => (locale.split('-', 1)[0] ?? '').toLowerCase();
const RIGHT_TO_LEFT = ['ar', 'fa', 'he', 'ur'];

export const textsFor = (locale: string): Texts => (languageOf(locale) === 'ar' ? AR : EN);
export const directionOf = (locale: string): 'rtl' | 'ltr' => (RIGHT_TO_LEFT.includes(languageOf(locale)) ? 'rtl' : 'ltr');

/** Where in the document it stands, as it is added to its title: `, page 3`. Nothing for what is not known. */
export function placeOf(texts: Texts, place: Place | undefined): string {
  if (place === undefined || (place.kind !== 'page' && place.kind !== 'sheet' && place.kind !== 'slide') || typeof place.number !== 'number') return '';
  return `${texts === AR ? '، ' : ', '}${texts[place.kind]} ${typeof place.name === 'string' ? place.name : `${place.number}${typeof place.to === 'number' ? `–${place.to}` : ''}`}`;
}
