/** The widget's own words. Everything else that is shown comes from the server. */
const EN = {
  title: 'Chat', close: 'Close the chat', messageLabel: 'Your message', send: 'Send', working: 'Working on it', opening: 'Opening the chat', you: 'You', assistant: 'Assistant',
  failed: 'That did not work. Please try again.', again: 'Try again', anew: 'Start a new chat', yes: 'Yes', no: 'No', confirm: 'Confirm', cancel: 'Cancel', more: 'more', sources: 'Sources',
  agree: 'I agree', decline: 'Not now', agreed: 'Thank you. Your agreement is recorded.', nothing: 'Nothing to show.', opensNew: 'opens in a new window',
};
export type Texts = Readonly<typeof EN>;

const AR: Texts = {
  title: 'محادثة', close: 'إغلاق المحادثة', messageLabel: 'رسالتك', send: 'إرسال', working: 'جارٍ العمل على طلبك', opening: 'جارٍ فتح المحادثة', you: 'أنت', assistant: 'المساعد',
  failed: 'لم ينجح ذلك. حاول مرة أخرى من فضلك.', again: 'حاول مرة أخرى', anew: 'ابدأ محادثة جديدة', yes: 'نعم', no: 'لا', confirm: 'تأكيد', cancel: 'إلغاء', more: 'أخرى', sources: 'المصادر',
  agree: 'أوافق', decline: 'ليس الآن', agreed: 'شكرًا لك. تم تسجيل موافقتك.', nothing: 'لا يوجد ما يُعرض.', opensNew: 'يفتح في نافذة جديدة',
};

const languageOf = (locale: string): string => (locale.split('-', 1)[0] ?? '').toLowerCase();
const RIGHT_TO_LEFT = ['ar', 'fa', 'he', 'ur'];

export const textsFor = (locale: string): Texts => (languageOf(locale) === 'ar' ? AR : EN);
export const directionOf = (locale: string): 'rtl' | 'ltr' => (RIGHT_TO_LEFT.includes(languageOf(locale)) ? 'rtl' : 'ltr');
