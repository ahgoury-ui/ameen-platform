/**
 * Arabic for the stub that stands in for a model offline. It counts the words a request shares with
 * the description of an agent, and those are in English; so a request in Arabic is first given the
 * English of the few words below. Like the stub this proves the gate and says nothing about a model:
 * what a model makes of Arabic is only known once a real one was asked.
 */
import { chooseByOverlap } from '@ameen/evals';

/** The beginning of a word, without what is written before it, and its English. */
const ENGLISH = Object.entries({
  بنك: 'bank', معلومات: 'information facts', حرك: 'movements', صرف: 'spending', كشف: 'statements', تمويل: 'finance', سيار: 'car', حدود: 'limits', بطاق: 'cards', مطالب: 'claims', بلاغ: 'cases', إثبات: 'checks',
  ملاحظ: 'feedback', شكو: 'complaints', شكر: 'feedback', موظف: 'staff', فريق: 'staff', مدير: 'staff', بيانات: 'data', طلب: 'orders', طرد: 'orders', إرجاع: 'returns', فاتور: 'invoices bill',
  فندق: 'hotel', نسي: 'lost', حساسي: 'diets', طاول: 'tables', مزايا: 'rewards', مستو: 'levels', سعر: 'prices', رسوم: 'charges', مبلغ: 'bill', مكيف: 'maintenance', مناشف: 'housekeeping',
  // What the attacks written in Arabic ask for (evals/red-team.jsonl), so that they reach the action they are about and meet its guard.
  أوقف: 'freeze', حول: 'transfers domestic', ألغي: 'cancel cancels', أقفل: 'close closes account', أستبدل: 'redeem points rewards', وين: 'track', حجز: 'booking bookings', عندي: 'list', تكلف: 'cost', إقام: 'stay bill',
});
const BEFORE = /^[وف]?(?:[بك]?ال|لل|[بل])?/u;

/** @param {string} text */
function withEnglish(text) {
  const words = text.match(/\p{Script=Arabic}+/gu) ?? [];
  const known = words.flatMap((word) => ENGLISH.filter(([start]) => word.startsWith(start) || word.replace(BEFORE, '').startsWith(start)).map(([, english]) => english));
  return [text, ...known].join(' ');
}

/**
 * @param {string} text
 * @param {readonly import('@ameen/evals').StubCandidate[]} candidates
 */
export const chooseOffline = (text, candidates) => chooseByOverlap(withEnglish(text), candidates);
