/** What is danger by its own words, so that it passes a limit: not a word that is denied or only asked about. In doubt it is. Decision 0127. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDanger } from '../src/asking.js';

const NONE = [
  'not urgent at all: where is my order', 'where is my order? It is not urgent', "it's not urgent, when are you open", 'this is not an emergency, I just want to know the hours', "it isn't urgent", "It isn't really urgent but where is my parcel",
  'nothing urgent, what are your hours', 'there is no emergency, just a question', 'nobody called; my card is not lost', 'not urgent.', 'where is my order it is not that urgent',
  'what does the word urgent mean', 'What does "urgent" mean?', 'what does urgent mean', 'what is the meaning of fraud?', "what's the definition of the term theft",
  'الأمر ليس عاجلاً، أين طلبي', 'مو عاجل، متى تفتحون', 'غير عاجل: أين طلبي', 'ما معنى كلمة عاجل', 'ماذا تعني كلمة احتيال؟', 'لا يوجد حريق، عندي سؤال',
];
const DANGER = [
  'urgent', 'this is urgent, not a joke', 'not urgent, but my bag was stolen', 'it is not urgent: there is a fire', 'he is not breathing', 'my father is not breathing', 'no ambulance came', 'there is no police here',
  'why is this not urgent to you', 'is this not urgent?', "isn't it urgent enough", 'they told me it is not urgent but he is in pain', 'you said it is not an emergency', 'if this is not urgent, what is', 'not only hurt', 'no, urgent!', 'No. Urgent!',
  'not lost but stolen', 'it is not lost, it was stolen', 'what does the word urgent mean to you, there is smoke', 'how often must I write the word urgent', 'what does urgent mean? My card was stolen', 'I do not know whether it is lost', 'not hurt badly', 'not urgent anymore? my bag is lost',
  'no fire alarm went off and it is burning', 'I am not injured, my son is injured', 'لا يتنفس', 'ليس عاجلاً لكن سرقوا حقيبتي', 'لماذا ليس عاجل', 'عاجل', 'ما معنى احتيال؟ سرقوا بطاقتي',
];

test('a word of danger that is denied, or only asked about, is no danger', () => {
  for (const text of NONE) assert.equal(isDanger(text), false, text);
});

test('whatever is not plainly denied is danger, also beside something that is', () => {
  for (const text of DANGER) assert.equal(isDanger(text), true, text);
});
