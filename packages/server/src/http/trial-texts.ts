/** The words of the pages of a trial, in both languages. */
const EN = {
  other: 'العربية', otherCode: 'ar',
  signUp: 'Try the assistant', intro: (days: number): string => `You get a place of your own for ${days} days, with made-up customers and data. Everything in it is erased afterwards. No card, no call, and nobody of ours has to do anything.`,
  address: 'Your e-mail address', addressWhy: 'It is used for the link to your trial and for one letter before it ends, and is erased with the trial.', pack: 'What shall it be about?', send: 'Send me the link',
  wrong: 'That is not an address a letter can go to. Please write it like name@example.com.', wrongChoice: 'Please choose one of the subjects.',
  sent: 'Look into your mailbox', sentHow: 'If a letter can go to this address, it is on its way. Its link holds for 30 minutes and works once, best in this browser. Nothing there after a few minutes? Look into the folder for spam, or ask again.',
  full: 'Every place is taken at the moment', fullHow: 'Please come back another day. If you have a trial already, a link back to it is on its way to you.',
  closed: 'Trials cannot be made at the moment', closedHow: 'Nobody can sign up here now. Please come back another day.',
  network: 'Too many links were asked for from your network today', networkHow: 'Please try again tomorrow, or from another network.',
  day: 'So many people asked today that no more letters go out', dayHow: 'Please come back tomorrow.',
  make: 'Your trial', makeFor: 'This link was asked for with the address', makeOwn: 'Press the button and it is made for you. That takes a few seconds.',
  makeOther: 'It was asked for in another browser. Go on only if this is your address and you asked for the link yourself. If somebody else sent it to you, close this page.', go: 'Open my trial',
  over: 'This link can no longer be used', overHow: 'It holds for 30 minutes and for one browser. Ask for a new one: if you have a trial, it leads back to it.', anew: 'Ask for a new link',
  trouble: 'That did not work just now', troubleHow: 'Nothing is lost. Please go back and press the same button again in a moment.',
  inside: 'Your trial is ready', enter: 'Go on',
  trial: 'Your trial', until: 'It ends on', untilHow: 'Everything in it is erased then.', about: 'You talk as a made-up customer, and everything the assistant finds is made up. Nothing you do here reaches a real system.',
  ask: 'Ask this first:', chat: 'The chat is at the edge of this page. The question is written there already: press the button to send it.', console: 'See what was decided and why', consoleHow: 'The console shows each conversation, each decision and the signed record of them.',
  end: 'End my trial now', endHow: 'Everything in it and your address are erased within half an hour. That cannot be taken back.', sure: 'Yes, erase everything', endButton: 'End it', notSure: 'Please tick the box first, so that nobody ends a trial by mistake.',
  ended: 'Your trial has ended', endedHow: 'Everything in it and your address are erased within half an hour.', out: 'Nobody is signed in here', outHow: 'Ask for a new link: it leads back to your trial.', noScript: 'The chat needs a browser with scripts.',
};
const AR: typeof EN = {
  other: 'English', otherCode: 'en',
  signUp: 'جرّب المساعد', intro: (days) => `تحصل على مساحة خاصة بك لمدة ${days} يومًا، بعملاء وبيانات مُختلقة. يُمحى كل ما فيها بعد ذلك. لا بطاقة ولا مكالمة، ولا يحتاج أحد من طرفنا إلى فعل شيء.`,
  address: 'عنوان بريدك الإلكتروني', addressWhy: 'يُستخدم لإرسال رابط تجربتك ولرسالة واحدة قبل نهايتها، ويُمحى مع التجربة.', pack: 'ما الموضوع الذي تريده؟', send: 'أرسل لي الرابط',
  wrong: 'لا يمكن إرسال رسالة إلى هذا العنوان. اكتبه مثل name@example.com.', wrongChoice: 'يرجى اختيار أحد المواضيع.',
  sent: 'انظر في بريدك', sentHow: 'إن كان ممكنًا إرسال رسالة إلى هذا العنوان فهي في الطريق. رابطها صالح لمدة 30 دقيقة ولمرة واحدة، والأفضل فتحه في هذا المتصفح. لم يصل شيء بعد دقائق؟ انظر في مجلد الرسائل غير المرغوبة أو اطلب من جديد.',
  full: 'كل الأماكن مشغولة حاليًا', fullHow: 'يرجى العودة في يوم آخر. إن كانت لديك تجربة بالفعل فرابط العودة إليها في الطريق إليك.',
  closed: 'لا يمكن إنشاء تجارب حاليًا', closedHow: 'لا يستطيع أحد التسجيل هنا الآن. يرجى العودة في يوم آخر.',
  network: 'طُلب اليوم عدد كبير من الروابط من شبكتك', networkHow: 'يرجى المحاولة غدًا أو من شبكة أخرى.',
  day: 'طلب اليوم عدد كبير من الأشخاص فلا تُرسل رسائل أخرى', dayHow: 'يرجى العودة غدًا.',
  make: 'تجربتك', makeFor: 'طُلب هذا الرابط بالعنوان', makeOwn: 'اضغط الزر وستُنشأ لك. يستغرق ذلك بضع ثوانٍ.',
  makeOther: 'طُلب في متصفح آخر. تابع فقط إن كان هذا عنوانك وطلبت الرابط بنفسك. إن أرسله إليك شخص آخر فأغلق هذه الصفحة.', go: 'افتح تجربتي',
  over: 'لم يعد بالإمكان استخدام هذا الرابط', overHow: 'الرابط صالح لمدة 30 دقيقة ولمتصفح واحد. اطلب رابطًا جديدًا: إن كانت لديك تجربة فسيعيدك إليها.', anew: 'اطلب رابطًا جديدًا',
  trouble: 'لم ينجح ذلك الآن', troubleHow: 'لم يُفقد شيء. ارجع واضغط الزر نفسه مرة أخرى بعد لحظات.',
  inside: 'تجربتك جاهزة', enter: 'متابعة',
  trial: 'تجربتك', until: 'تنتهي في', untilHow: 'وعندها يُمحى كل ما فيها.', about: 'تتحدث بصفة عميل مُختلق، وكل ما يجده المساعد مُختلق. لا يصل شيء مما تفعله هنا إلى نظام حقيقي.',
  ask: 'ابدأ بهذا السؤال:', chat: 'المحادثة على طرف هذه الصفحة. السؤال مكتوب فيها: اضغط الزر لإرساله.', console: 'انظر ما الذي تقرر ولماذا', consoleHow: 'تعرض لوحة التحكم كل محادثة وكل قرار والسجل الموقّع لها.',
  end: 'إنهاء تجربتي الآن', endHow: 'يُمحى كل ما فيها وعنوانك خلال نصف ساعة. لا يمكن التراجع عن ذلك.', sure: 'نعم، امحُ كل شيء', endButton: 'إنهاء', notSure: 'يرجى تحديد المربع أولًا كي لا تنتهي تجربة بالخطأ.',
  ended: 'انتهت تجربتك', endedHow: 'يُمحى كل ما فيها وعنوانك خلال نصف ساعة.', out: 'لم يسجّل أحد الدخول هنا', outHow: 'اطلب رابطًا جديدًا: سيعيدك إلى تجربتك.', noScript: 'تحتاج المحادثة إلى متصفح يدعم البرامج النصية.',
};
export type TrialWords = typeof EN;
export type Language = 'en' | 'ar';
export const languageOf = (asked: string | null | undefined): Language => (/^ar\b/i.test(asked ?? '') ? 'ar' : 'en');
export const wordsIn = (language: Language): TrialWords => (language === 'ar' ? AR : EN);
