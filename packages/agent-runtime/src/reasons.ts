/** Why a request came to nothing, in the customer's language. English is the gateway's own sentence for the code; the others say the same and no more. */
import type { ErrorCode, Locale, PublicError } from '@ameen/kernel';

const ARABIC: Readonly<Record<ErrorCode, string>> = {
  tenant_missing: 'هذا الطلب غير مرتبط بأي جهة، لذلك لا يمكن معالجته.',
  tenant_scope_violation: 'تجاوز هذا الطلب حدود الجهة التي يتبعها، ورُفض.',
  validation_failed: 'الطلب غير صالح. تحقق من القيم وحاول مرة أخرى.',
  not_found: 'لم يُعثر على المطلوب.',
  conflict: 'تغيّر هذا العنصر أو أنه موجود من قبل. أعد التحميل وحاول مرة أخرى.',
  unauthenticated: 'يلزم تسجيل الدخول لهذا الطلب.',
  forbidden: 'ليس لديك إذن لهذا الطلب.',
  policy_denied: 'لا تسمح القواعد السارية بهذا الطلب.',
  confirmation_required: 'يحتاج هذا الإجراء إلى تأكيدك قبل تنفيذه.',
  confirmation_invalid: 'التأكيد غير صالح أو انتهت مدته. ابدأ الإجراء من جديد.',
  binding_missing: 'هذا الإجراء غير متصل بأي نظام بعد، لذلك لا يمكن تنفيذه.',
  credential_missing: 'لا يمكن تنفيذ هذا الإجراء لأن الدخول إلى النظام المتصل لم يُهيَّأ.',
  consent_missing: 'يحتاج هذا الطلب إلى موافقة لم تُعطَ.',
  signature_invalid: 'تعذر التحقق من أحد التوقيعات، لذلك رُفض الطلب.',
  integrity_failed: 'لم تجتز بيانات محمية فحص سلامتها، لذلك رُفض الطلب.',
  algorithm_unsupported: 'خوارزمية تشفير لازمة غير متاحة هنا.',
  algorithm_mismatch: 'قيمة تشفيرية لا تطابق المفتاح المستخدم معها.',
  algorithm_not_allowed: 'تستخدم قيمة تشفيرية خوارزمية غير مقبولة هنا.',
  residency_violation: 'كان هذا الطلب سينقل بيانات خارج منطقتها المسموح بها، ورُفض.',
  budget_exhausted: 'استُنفدت ميزانية استخدام هذه الخدمة. حاول لاحقاً.',
  rate_limited: 'عدد الطلبات كبير. انتظر قليلاً وحاول مرة أخرى.',
  timeout: 'استغرق الطلب وقتاً أطول من اللازم. حاول مرة أخرى.',
  unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
  outcome_unknown: 'لا يُعرف ما إذا كان هذا قد نُفِّذ. تحقق قبل المحاولة مرة أخرى.',
  internal: 'حدث خطأ لدينا، ولم يكتمل الطلب.',
};

export const reasonOf = ({ code, message }: PublicError, locale: Locale): string => (/^ar\b/.test(locale) ? ARABIC[code] : message);
