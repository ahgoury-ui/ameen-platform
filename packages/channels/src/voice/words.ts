/** The sentences of the voice itself, in English and Arabic: what is said where no turn answers. */
import type { LocalizedText } from '@ameen/kernel';
import { isArabic } from '../whatsapp/words.js';

const WORDS = {
  notice: {
    en: 'You can speak here. What you say is made into text by a speech service, and the text is kept and answered like anything you write. The answers that are read aloud to you pass through the same service, with everything in them. The sound is not kept by us. If you agree, press “I agree”. You can also go on in writing.',
    ar: 'يمكنك التحدث هنا. تحوّل خدمة صوتية ما تقوله إلى نص، ويُحفظ النص ويُجاب عنه مثل أي رسالة تكتبها. تمر الإجابات التي تُقرأ عليك بكل ما فيها عبر الخدمة نفسها. نحن لا نحتفظ بالصوت. إذا كنت موافقاً فاضغط «أوافق». يمكنك أيضاً المتابعة كتابةً.',
  },
  working: { en: 'One moment, I am working on it.', ar: 'لحظة من فضلك، أعمل على طلبك.' },
  person: { en: 'A person wrote to you. You can read it in the chat.', ar: 'كتب لك أحد الموظفين. يمكنك قراءة رسالته في المحادثة.' },
  passedOn: { en: 'Your message was given to the person who answers you. The answer will stand in the chat.', ar: 'سُلّمت رسالتك إلى الموظف الذي يرد عليك. سيظهر الرد في المحادثة.' },
  goOn: { en: 'There is more. Say “go on” to hear it.', ar: 'هناك المزيد. قل «تابع» لسماعه.' },
  youCanSay: { en: 'You can say:', ar: 'يمكنك أن تقول:' },
  /** Between the two ends of a range. */
  upTo: { en: 'to', ar: 'إلى' },
  source: { en: 'This is from:', ar: 'المصدر:' },
  link: { en: 'the link in the chat', ar: 'الرابط في المحادثة' },
  // On a telephone there is no chat to look at.
  passedOnCall: { en: 'Your words were given to the person who answers you. What they write is read to you here.', ar: 'سُلّم ما قلته إلى الموظف الذي يرد عليك. سيُقرأ لك هنا ما يكتبه.' },
  linkCall: { en: 'a link that is not read aloud', ar: 'رابط لا يُقرأ' },
  ending: { en: 'ending in', ar: 'ينتهي بـ' },
} as const satisfies Record<string, LocalizedText>;

export type VoiceWordsId = keyof typeof WORDS;
/** What a client may have said to it by name. */
export const SAYINGS = ['notice', 'working', 'person'] as const;
export type Saying = (typeof SAYINGS)[number];
/** Counts up when the notice changes: somebody agreed to the words of one version. */
export const NOTICE_VERSION = '1';

export const voiceWords = (id: VoiceWordsId, locale: string): string => WORDS[id][isArabic(locale) ? 'ar' : 'en'];
export const allVoiceWords = (): readonly string[] => Object.values(WORDS).flatMap(({ en, ar }) => [en, ar]);

const GO_ON = /^(?:(?:please )?(?:go on|continue|more|read on|next|keep going)|تابع|اكمل|أكمل|استمر|المزيد|التالي)(?:[,، ]+(?:please|من فضلك))?[.!،, ]*$/iu;
/** Whether somebody wants to hear the rest of a long answer. */
export const saysGoOn = (text: string): boolean => text.length <= 40 && GO_ON.test(text.trim());
