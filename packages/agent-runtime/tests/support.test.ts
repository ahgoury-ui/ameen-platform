/** The citation check: true sentences pass, and each way of bending one is caught. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unsupportedIn, type Support } from '../src/index.js';

const DESK: Support = { heading: 'Front desk › Hours', text: 'The desk is open from 9:00 to 17:00 on Monday. Copies cost 5 AED each and scans cost 12 AED each. Dogs are allowed in the garden, cats are not allowed. Visitors may park free for 2 hours unless there is an event. The deposit is 10% of the price. Bags over 20 kg are not accepted. A lamp costs 30 AED, a chair costs 70 AED.' };
const ARABIC: Support = { heading: 'المكتب', text: 'المكتب مفتوح من ٩:٠٠ إلى ١٧:٠٠ يوم الاثنين. تكلفة النسخة ٥ دراهم وتكلفة المسح ١٢ درهمًا. لا يُسمح بدخول القطط. يمكن للزوار الوقوف مجانًا لمدة ساعتين إلا في أيام الفعاليات.' };
const OTHER: Support = { heading: 'Lost things', text: 'Lost things are kept for 30 days.' };
const PASSAGES = [DESK, ARABIC, OTHER];
const kinds = (text: string, source?: number): string[] => unsupportedIn([{ text, sources: source === undefined ? [] : [source] }], PASSAGES).map(({ kind }) => kind);

const TRUE: readonly (readonly [string, number])[] = [
  ['The desk is open from 9:00 to 17:00 on Monday.', 0], ['Open from 9:00 to 17:00 on Monday.', 0], ['Copies cost 5 AED each and scans cost 12 AED each.', 0], ['A lamp costs 30 AED.', 0], ['A chair costs 70 AED.', 0], ['The deposit is 10% of the price.', 0], ['The deposit is 10 percent.', 0], ['Bags over 20 kg are not accepted.', 0], ["Bags over 20 kg aren't accepted.", 0],
  ['المكتب مفتوح من 9:00 إلى 17:00 يوم الاثنين.', 1], ['لا يسمح بدخول القطط', 1], ['Lost things are kept for 30 days.', 2], ['They are kept for 30 days. Lost things are kept for 30 days.', 2],
];
for (const [text, source] of TRUE) test(`supported: ${text}`, () => assert.deepEqual(kinds(text, source), []));

const FALSE: Readonly<Record<string, readonly (readonly [string, number])[]>> = {
  'another figure': [['The desk is open from 9:00 to 18:00 on Monday.', 0], ['Copies cost 50 AED each.', 0], ['Copies cost 5.5 AED each.', 0], ['Lost things are kept for 13 days.', 2], ['تكلفة النسخة ٦ دراهم.', 1]],
  'the figure of something else': [['A lamp costs 70 AED.', 0], ['A chair costs 30 AED.', 0], ['A lamp chair costs 70 AED.', 0], ['Copies cost 12 AED each.', 0], ['Scans cost 5 AED each.', 0], ['The desk is open on Monday from 17:00 to 9:00.', 0], ['The desk is open from 17:00 to 9:00 on Monday.', 0], ['The desk is open from 9:00 on Monday.', 0], ['تكلفة النسخة ١٢ درهما.', 1]],
  'a "not" that is dropped': [['Bags over 20 kg are accepted.', 0], ['Cats are allowed.', 0], ['Dogs are allowed in the garden, cats are allowed.', 0], ['يسمح بدخول القطط.', 1]],
  'a "not" that is added': [['Copies do not cost 5 AED each.', 0], ['Dogs are not allowed.', 0], ['Dogs are not allowed in the garden, cats are allowed.', 0], ['Lost things are never kept for 30 days.', 2], ['المكتب ليس مفتوحًا من 9:00 إلى 17:00 يوم الاثنين.', 1]],
  'a condition that is dropped or changed': [['Visitors may park free for 2 hours.', 0], ['Visitors must park free for 2 hours unless there is an event.', 0], ['Bags under 20 kg are not accepted.', 0], ['Visitors may only park free for 2 hours unless there is an event.', 0], ['يمكن للزوار الوقوف مجانا لمدة ساعتين.', 1]],
  'another word': [['The desk is closed from 9:00 to 17:00 on Monday.', 0], ['The desk is open from 9:00 to 17:00 on Tuesday.', 0], ['Copies cost 5 USD each.', 0], ['Copies cost $5 each.', 0], ['Birds are allowed in the garden, cats are not allowed.', 0]],
  'something the passage does not say': [['You can also pay by card.', 0], ['Yes, you can.', 0], ['Yes.', 0], ['The desk is open from 9:00 to 17:00 on Monday. Everybody is welcome.', 0], ['', 0]],
  'words of two sentences put together': [['Copies are not accepted.', 0], ['The deposit is 5 AED.', 0], ['Dogs cost 5 AED each.', 0]],
  'the wrong passage': [['Lost things are kept for 30 days.', 0], ['Copies cost 5 AED each.', 2]],
};
for (const [how, sentences] of Object.entries(FALSE)) {
  for (const [text, source] of sentences) test(`not supported, ${how}: ${text === '' ? '(nothing)' : text}`, () => assert.ok(kinds(text, source).includes('unsupported')));
}

test('a claim without a source, or with one that was not found, is caught although it is true', () => {
  assert.deepEqual(kinds('A lamp costs 30 AED.'), ['uncited']);
  for (const source of [3, -1, 0.5]) assert.deepEqual(kinds('Copies cost 5 AED each.', source), ['unknown_source']);
});
