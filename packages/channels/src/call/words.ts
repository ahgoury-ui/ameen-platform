/** What the telephone says where no turn answers, in English and Arabic. */
import type { LocalizedText } from '@ameen/kernel';
import { isArabic } from '../whatsapp/words.js';

const WORDS = {
  notice: { en: 'What you say in this call is made into text by the telephone provider, and the text is answered and kept like a written message. We keep no sound.', ar: 'يحوّل مزوّد خدمة الهاتف ما تقوله في هذه المكالمة إلى نص، ويُجاب عن النص ويُحفظ مثل أي رسالة مكتوبة. نحن لا نحتفظ بالصوت.' },
  agree: { en: 'If you agree, and to go on in English, press {key}.', ar: 'إذا كنت موافقاً وللمتابعة بالعربية، اضغط {key}.' },
  notAgreed: { en: 'You did not agree, so nothing was listened to, and this call ends here. You can also write to us on our site.', ar: 'لم توافق، ولذلك لم نستمع إلى أي شيء، وتنتهي المكالمة هنا. يمكنك أيضاً مراسلتنا عبر موقعنا.' },
  welcome: { en: 'Thank you. For a person press 0, to hear something again press star, and to sign in press 9. What can I do for you?', ar: 'شكراً لك. للتحدث إلى موظف اضغط 0، ولإعادة ما قيل اضغط النجمة، ولتسجيل الدخول اضغط 9. كيف يمكنني مساعدتك؟' },
  onlyPerson: { en: 'Thank you. The assistant cannot take new requests at the moment. For a person press 0, or say what is urgent. To hear this again press star.', ar: 'شكراً لك. لا يمكن للمساعد استقبال طلبات جديدة في الوقت الحالي. للتحدث إلى موظف اضغط 0، أو قل ما هو عاجل. ولإعادة ما قيل اضغط النجمة.' },
  yesNo: { en: 'On the telephone: press 1 for yes, or 2 for no.', ar: 'على الهاتف: اضغط 1 للموافقة أو 2 للرفض.' },
  howToSignIn: {
    en: 'Sign in on our site, open the chat there, and choose “I am on the telephone”. It shows 8 digits. Press them on your telephone now. Do this only because you called us yourself, and never tell anybody the digits.',
    ar: 'سجّل الدخول في موقعنا وافتح المحادثة هناك واختر «أنا على الهاتف». ستظهر لك 8 أرقام، اضغطها الآن على هاتفك. افعل ذلك فقط لأنك اتصلت بنا بنفسك، ولا تخبر أحداً بهذه الأرقام.',
  },
  takeTime: { en: 'Take your time. When you see the 8 digits, press them.', ar: 'خذ وقتك. عندما تظهر لك الأرقام الثمانية، اضغطها.' },
  signInOffer: { en: 'This needs you to sign in. To hear how, press 9.', ar: 'يتطلب هذا تسجيل الدخول. لمعرفة الطريقة اضغط 9.' },
  signInMore: { en: 'This cannot be done in a call. Please do it on our site.', ar: 'لا يمكن تنفيذ ذلك في مكالمة. يرجى القيام به عبر موقعنا.' },
  signedIn: { en: 'You are signed in for this call. Please say again what you need.', ar: 'تم تسجيل دخولك لهذه المكالمة. يرجى إعادة ما تحتاج إليه.' },
  alreadyIn: { en: 'You are signed in already.', ar: 'لقد سجّلت الدخول بالفعل.' },
  codeWrong: { en: 'Those are not the digits our site shows now. Please look again and press all 8.', ar: 'هذه ليست الأرقام المعروضة الآن في موقعنا. يرجى التحقق والضغط على الأرقام الثمانية كلها.' },
  codePart: { en: 'Those were not all 8 digits, and nothing was done with them. Please press all 8, one after the other. If you mean another number, say what it is for.', ar: 'لم تكن هذه الأرقام الثمانية كلها ولم يُنفَّذ بها شيء. يرجى الضغط على الأرقام الثمانية واحداً تلو الآخر. وإذا كنت تقصد رقماً آخر، فاذكر الغرض منه.' },
  codeFirst: { en: 'Nothing was done with those 8 digits. If they are the ones our site shows, press 9 first and then press them again. If they are another number, say what it is for.', ar: 'لم يُنفَّذ شيء بهذه الأرقام الثمانية. إذا كانت هي المعروضة في موقعنا، فاضغط 9 أولاً ثم اضغطها مرة أخرى. وإذا كانت رقماً آخر، فاذكر الغرض منه.' },
  codeOver: { en: 'Nobody can sign in by digits in this call any more. Nobody was signed in. You can go on without it, or use our site.', ar: 'لم يعد تسجيل الدخول بالأرقام ممكناً في هذه المكالمة، ولم يُسجَّل دخول أحد. يمكنك المتابعة من دونه أو استخدام موقعنا.' },
  consentMissing: { en: 'You were not signed in, because a consent of yours is missing. You can give it on our site.', ar: 'لم يتم تسجيل دخولك لأن موافقة منك غير موجودة. يمكنك منحها عبر موقعنا.' },
  signInOver: { en: 'Your sign-in has ended. If you asked for something just now, you can see on our site what became of it.', ar: 'انتهى تسجيل دخولك. إذا كنت قد طلبت شيئاً للتو، يمكنك الاطلاع على ما آل إليه عبر موقعنا.' },
  silent: { en: 'I did not hear anything.', ar: 'لم أسمع شيئاً.' },
  lost: { en: 'What you said did not reach me, and nothing was done with it. Please say it again.', ar: 'لم يصلني ما قلته ولم يُنفَّذ به شيء. يرجى إعادته.' },
  stillThere: { en: 'Are you still there?', ar: 'هل ما زلت معي؟' },
  goodbye: { en: 'I do not hear anybody, so this call ends here. Goodbye.', ar: 'لا أسمع أحداً، ولذلك تنتهي المكالمة هنا. مع السلامة.' },
  goodbyeOpen: { en: 'I do not hear anybody, so this call ends here. What waited for your answer was not carried out. Goodbye.', ar: 'لا أسمع أحداً، ولذلك تنتهي المكالمة هنا. ما كان بانتظار ردك لم يُنفَّذ. مع السلامة.' },
  working: { en: 'One moment, I am working on it.', ar: 'لحظة من فضلك، أعمل على طلبك.' },
  stillWorking: { en: 'I am still working on it.', ar: 'ما زلت أعمل على طلبك.' },
  notKnown: { en: 'It takes too long, and it is not known yet how it ended. Before you ask for it again, look on our site or ask a member of staff. This call ends here.', ar: 'يستغرق الأمر وقتاً طويلاً ولا يُعرف بعد كيف انتهى. قبل أن تطلبه مرة أخرى، راجع موقعنا أو اسأل أحد الموظفين. تنتهي المكالمة هنا.' },
  stopped: { en: 'The assistant is not available at the moment, so this call ends here.', ar: 'المساعد غير متاح حالياً، ولذلك تنتهي المكالمة هنا.' },
  stoppedOpen: { en: 'It is not known whether what you asked for last was carried out. Look on our site, or ask a member of staff.', ar: 'لا يُعرف ما إذا كان آخر ما طلبته قد نُفِّذ. راجع موقعنا أو اسأل أحد الموظفين.' },
  notDone: { en: 'What waited for your answer was not carried out.', ar: 'ما كان بانتظار ردك لم يُنفَّذ.' },
  timeOver: { en: 'The time of this call is over. You can go on writing on our site. Goodbye.', ar: 'انتهى وقت هذه المكالمة. يمكنك المتابعة كتابةً عبر موقعنا. مع السلامة.' },
  usedUp: { en: 'The assistant cannot go on with calls at the moment, so this call ends here. Nothing was done with what you said last. You can write to us on our site.', ar: 'لا يمكن للمساعد متابعة المكالمات حالياً، ولذلك تنتهي المكالمة هنا. لم يُنفَّذ شيء بما قلته أخيراً. يمكنك مراسلتنا عبر موقعنا.' },
  full: { en: 'We cannot take this call now. Please write to us on our site, or call later.', ar: 'لا يمكننا استقبال هذه المكالمة الآن. يرجى مراسلتنا عبر موقعنا أو الاتصال لاحقاً.' },
  callOver: { en: 'This call cannot go on. Please call again.', ar: 'لا يمكن متابعة هذه المكالمة. يرجى الاتصال مرة أخرى.' },
  cut: { en: 'This call cannot go on. If you asked for something and heard no answer to it, it is not known whether it was carried out. Please look on our site, or ask a member of staff.', ar: 'لا يمكن متابعة هذه المكالمة. إذا طلبت شيئاً ولم تسمع رداً عليه، فلا يُعرف ما إذا كان قد نُفِّذ. يرجى مراجعة موقعنا أو سؤال أحد الموظفين.' },
  personHere: { en: 'Nobody can put this call through or call you back. You can stay on the line: what a member of staff writes is read to you here. It cannot reach you after this call, because you are not signed in. If you sign in, that request is closed, and you can ask again.', ar: 'لا يمكن تحويل هذه المكالمة ولن يعاود أحد الاتصال بك. يمكنك البقاء على الخط، وسيُقرأ لك هنا ما يكتبه الموظف. لا يمكن أن يصلك بعد هذه المكالمة لأنك لم تسجّل الدخول. وإذا سجّلت الدخول، يُغلق هذا الطلب ويمكنك تقديمه من جديد.' },
  personClosed: { en: 'What you asked a person for before you signed in is closed, because nobody knew then who asked. If you still need a person, press 0.', ar: 'أُغلق ما طلبته من موظف قبل تسجيل الدخول، لأنه لم يكن معروفاً حينها من صاحب الطلب. إذا كنت ما زلت بحاجة إلى موظف، فاضغط 0.' },
  personLost: { en: 'What you asked a person for before you signed in does not go on here, and no answer to it is read to you. If you still need a person, press 0.', ar: 'لا يُتابَع هنا ما طلبته من موظف قبل تسجيل الدخول، ولن يُقرأ لك رد عليه. إذا كنت ما زلت بحاجة إلى موظف، فاضغط 0.' },
  personSite: { en: 'Nobody can put this call through or call you back. You can stay on the line, and what a member of staff writes is read to you here. After the call you find it in the chat on our site.', ar: 'لا يمكن تحويل هذه المكالمة ولن يعاود أحد الاتصال بك. يمكنك البقاء على الخط، وسيُقرأ لك هنا ما يكتبه الموظف. وبعد المكالمة تجده في المحادثة على موقعنا.' },
  staffWrites: { en: 'A member of staff writes:', ar: 'يكتب لك أحد الموظفين:' },
  staffWaits: { en: 'Nothing has been written to you yet. I am waiting with you.', ar: 'لم يُكتب لك شيء بعد. أنتظر معك.' },
  askPerson: { en: 'I want to talk to a person', ar: 'أريد التحدث إلى موظف' },
} as const satisfies Record<string, LocalizedText>;

export type CallWordsId = keyof typeof WORDS;
/** Counts up when the notice changes. */
export const CALL_NOTICE_VERSION = '1';

export const callWords = (id: CallWordsId, locale: string, values: Readonly<Record<string, string>> = {}): string => WORDS[id][isArabic(locale) ? 'ar' : 'en'].replace(/\{(\w+)\}/g, (_whole, name: string) => values[name] ?? '');
export const allCallWords = (): readonly LocalizedText[] => Object.values(WORDS);
