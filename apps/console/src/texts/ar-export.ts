import type { enExport } from './en-export.js';

export const arExport: Readonly<Record<keyof typeof enExport, string>> = {
  's.securityExport': 'الأحداث الأمنية', 'i.securityExport': 'تسجيل الدخول واستخدام الصلاحيات ومنح الطوارئ والهجمات التي أُوقفت وتغييرات المفاتيح والوصول، تُرسل إلى نظام المراقبة الأمنية لديكم (SIEM) فور تسجيلها.',
  's.exportDelivery': 'الإرسال', 'h.exportDelivery': 'لا يضيع شيء حين لا يستجيب نظامكم: تبقى الأحداث في سجل هذا المستأجر وتُرسل حين يستجيب من جديد. ويُشار إلى الأشخاص برمز، لا بالاسم أبدًا.',
  'a.setExport': 'ضبط الإرسال', 'h.setExport': 'يقرر شخص ثانٍ. ويبدأ الإرسال بحدث ضبطه.',
  'a.exportOff': 'إيقاف الإرسال', 'h.exportOff': 'يقرر شخص ثانٍ. ويُرسل ما سُجّل حتى تلك اللحظة، خلال يوم واحد على الأكثر إن لم يستجب المستقبِل، وآخر ما يُرسل أن الإرسال أُوقف.',
  'l.sendTo': 'العنوان', 'h.sendTo': 'عنوان https يستقبل الأحداث أسطرًا من JSON، بلا اسم ولا كلمة مرور ولا معاملات بحث.',
  'l.credentialRef': 'مكان السر', 'h.exportSecret': 'مرجع مثل env:NAME كما رتّبه المشغّل لكم، وليس السر نفسه أبدًا.',
  'l.authScheme': 'الكلمة قبل السر', 'h.authScheme': 'ما يتوقعه نظامكم في ترويسة Authorization، مثل Bearer أو Splunk.',
  'l.deliveredAt': 'آخر تسليم', 'l.deliveredThrough': 'سُلّم حتى السجل رقم', 'l.failingSince': 'متعثر منذ', 'l.exportFailure': 'سبب التعثر', 'l.nextTry': 'المحاولة التالية',
  'v.off': 'متوقف', 'v.delivering': 'يُرسل', 'v.failing': 'متعثر',
};
