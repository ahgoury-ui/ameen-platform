import type { enEvidence } from './en-evidence.js';

export const arEvidence: Readonly<Record<keyof typeof enEvidence, string>> = {
  's.receipts': 'الإيصالات', 'i.receipts': 'إيصال موقّع لكل إجراء طُلب، سواء نُفِّذ أم رُفض. ويبيّن ما قررته القواعد وما آل إليه الطلب.',
  's.receiptList': 'ما طُلب', 'h.receiptList': 'الأحدث أولًا. قيم الإجراء ليست في إيصاله، بل بصمتها فقط.',
  'l.decision': 'حكم القواعد', 'l.settledAt': 'حُسم عند', 'l.rulesUsed': 'القواعد السارية',
  'v.executed': 'نُفِّذ', 'v.awaiting_confirmation': 'سُئل العميل', 'v.declined': 'قال العميل لا', 'v.step_up_required': 'يلزم دخول أقوى', 'v.escalated': 'أُحيل إلى موظف',
  'v.allow': 'السماح', 'v.deny': 'الرفض', 'v.confirm': 'سؤال العميل', 'v.step_up': 'طلب دخول أقوى', 'v.escalate': 'الإحالة إلى موظف',
  'v.token': 'جواب عن سؤال لم يُطرح', 'v.resolution': 'إيجاد الإجراء', 'v.validation': 'فحص القيم', 'v.precondition': 'ما يجب توفره أولًا', 'v.binding': 'الاتصال', 'v.execution': 'النظام',
  's.evidence': 'الأدلة', 'i.evidence': 'ما تفعله المنصة إلى جانب ما تطلبه القوانين والمعايير، وحزم موقّعة يفحصها المدقق من دون المنصة. صُممت المنصة لدعم الامتثال، ولا شيء هنا يقول إن متطلبًا قد استُوفي.',
  's.frameworks': 'القوانين والمعايير', 'h.frameworks': 'الثغرة شيء لا تفعله المنصة. والبند الذي يخصكم لا يستوفيه إلا مؤسستكم. هذا الجدول ليس مشورة قانونية، وهو مكتوب بالإنجليزية.',
  'l.clauses': 'البنود', 'l.contributes': 'تسهم فيه المنصة', 'l.gaps': 'ثغرات المنصة', 'l.forCustomer': 'عليكم القيام به', 'l.confirmedInText': 'تأكد من النص نفسه',
  'a.clauses': 'عرض البنود', 'a.makeEvidence': 'إعداد حزمة', 'h.makeEvidence': 'ملف موقّع فيه سجلات هذه الأيام والتغييرات والنماذج والموافقات وطلبات البيانات وهذا الجدول. ويُحجب فيه من تخدمونهم. يُسجَّل أنك أعددته، ولا يُحفظ الملف هنا.',
  'l.firstDay': 'اليوم الأول', 'l.lastDay': 'اليوم الأخير', 'h.dayInUtc': 'السنة ثم الشهر ثم اليوم، مثل 2026-01-31. حتى 400 يوم، بالتوقيت العالمي.',
  's.integrity': 'سلامة السجل', 'h.integrity': 'يقرأ كل قيد ورابط وتوقيع كما هو محفوظ. ويستغرق وقتًا إن كانت القيود كثيرة.',
  's.evidencePacks': 'الحزم التي أُعدت', 'h.evidencePacks': 'ببصمة الملف يُعرف أنه واحد من هذه.', 'l.framework': 'الإطار', 'l.records': 'القيود', 'l.made': 'وقت الإعداد',
  'u.gapsFirst': 'الثغرات', 'u.noGaps': 'لا يذكر الجدول هنا ثغرة للمنصة. وقد توجد ثغرات لم يرها أحد.', 'u.allClauses': 'كل البنود', 'u.sources': 'مصدر هذا', 'u.opened': 'فُتح في', 'u.appliesFrom': 'يسري من',
  'l.clause': 'البند', 'l.about': 'موضوعه', 'l.whose': 'على من يقع', 'l.byWhat': 'ما يسهم فيه', 'l.confirmed': 'البند نفسه',
  'v.fit_platform': 'تسهم فيه المنصة', 'v.fit_not_met': 'ثغرة', 'v.fit_customer': 'عليكم', 'v.fit_not_applicable': 'لا ينطبق',
  'v.mark_confirmed': 'قُرئ في النص', 'v.mark_secondary': 'معروف من غيره', 'v.mark_not_confirmed': 'غير مؤكد',
};
