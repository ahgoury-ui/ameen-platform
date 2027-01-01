/** The letters to somebody who tries the platform. They are ours to the word: of what a visitor chose, only the language and the pack are in them. */
import type { Locale, Mail } from '@ameen/kernel';

const isArabic = (locale: Locale): boolean => locale.split('-', 1)[0] === 'ar';
/** A day as both languages write it without doubt. */
const dayOf = (time: string): string => time.slice(0, 10);

export function linkLetter(to: string, { locale, url, id, minutes }: { readonly locale: Locale; readonly url: string; readonly id: string; readonly minutes: number }): Mail {
  return isArabic(locale)
    ? { id, to, subject: 'رابط تجربتك', text: `مرحبًا،\n\nطُلب بهذا العنوان رابط إلى تجربة للمنصة. يمكن فتحه مرة واحدة خلال ${minutes} دقيقة:\n\n${url}\n\nإن لم تطلبه فلا تفعل شيئًا: لن تُنشأ أي تجربة ما لم يُفتح الرابط ويُضغط الزر في صفحته.\n` }
    : { id, to, subject: 'Your link to a trial', text: `Hello,\n\nA link to a trial of the platform was asked for with this address. It opens once, within ${minutes} minutes:\n\n${url}\n\nIf this was not you, do nothing: no trial is made unless the link is opened and the button on its page is pressed.\n` };
}

export function endLetter(to: string, { locale, endsAt, url, id }: { readonly locale: Locale; readonly endsAt: string; readonly url: string; readonly id: string }): Mail {
  return isArabic(locale)
    ? { id, to, subject: 'تجربتك تنتهي قريبًا', text: `مرحبًا،\n\nتنتهي تجربتك للمنصة في ${dayOf(endsAt)} (بالتوقيت العالمي). بعد ذلك يُمحى كل ما فيها، ومعه هذا العنوان.\n\nللعودة إليها قبل ذلك اطلب رابطًا جديدًا هنا:\n\n${url}\n` }
    : { id, to, subject: 'Your trial ends soon', text: `Hello,\n\nYour trial of the platform ends on ${dayOf(endsAt)} (UTC). Everything in it is erased after that, and this address with it.\n\nTo go back to it before then, ask for a new link here:\n\n${url}\n` };
}
