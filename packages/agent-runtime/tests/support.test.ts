/** The citation check: whole sentences of the passage pass, whatever is changed in one is caught, and what is sent is the passage's own text with all that belongs to it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotationsOf, unsupportedIn, type Support } from '../src/index.js';

const DESK: Support = { title: 'Front desk › Hours', text: 'The desk is open from 9:00 to 17:00 on Monday. Copies cost 5 AED each and scans cost 12 AED each. Dogs are allowed in the garden, cats are not allowed. Visitors may park free for 2 hours unless there is an event. The deposit is 10% of the price. Bags over 20 kg are not accepted. A lamp costs 30 AED, a chair costs 70 AED.' };
const ARABIC: Support = { title: 'المكتب', text: 'المكتب مفتوح من ٩:٠٠ إلى ١٧:٠٠ يوم الاثنين. تكلفة النسخة ٥ دراهم وتكلفة المسح ١٢ درهمًا. لا يُسمح بدخول القطط. يمكن للزوار الوقوف مجانًا لمدة ساعتين إلا في أيام الفعاليات.' };
const OTHER: Support = { title: 'Lost things', text: 'Lost things are kept for 30 days.' };
const PASSAGES = [DESK, ARABIC, OTHER];
const kinds = (text: string, source?: number): string[] => unsupportedIn([{ text, sources: source === undefined ? [] : [source] }], PASSAGES).map(({ kind }) => kind);

const TRUE: readonly (readonly [string, number])[] = [
  ['The desk is open from 9:00 to 17:00 on Monday.', 0], ['Copies cost 5 AED each and scans cost 12 AED each', 0], ['the DEPOSIT is 10% of the price.', 0], ['Bags over 20 kg are not accepted.', 0],
  ['المكتب مفتوح من 9:00 إلى 17:00 يوم الاثنين.', 1], ['لا يسمح بدخول القطط', 1], ['Lost things are kept for 30 days.', 2],
];
/** True, and refused all the same: nobody but a person can tell these from the ones below. The passage is quoted then. */
const REWORDED: readonly (readonly [string, number])[] = [
  ['Open from 9:00 to 17:00 on Monday.', 0], ['A lamp costs 30 AED.', 0], ['A chair costs 70 AED.', 0], ['The deposit is 10 percent.', 0], ["Bags over 20 kg aren't accepted.", 0], ['They are kept for 30 days. Lost things are kept for 30 days.', 2],
];
for (const [text, source] of REWORDED) test(`refused although it is true: ${text}`, () => assert.deepEqual([...new Set(kinds(text, source))], ['unsupported']));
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

/** Title, passage, and a sentence that says something else. */
const BENT: readonly (readonly [string, string, string])[] = [
  ['Gold card and Silver card fees', 'The silver card costs 10 dinars a year.', 'The gold card costs 10 dinars a year.'], ['Bookings', 'Deposits are non-refundable.', 'Deposits are refundable.'],
  ['Rooms', 'Check out is at 12:00.', 'Check in is at 12:00.'], ['Privacy', 'Customers are opted out of marketing calls.', 'Customers are opted in of marketing calls.'], ['Desk', 'The desk closes at 10 pm.', 'The desk closes at 10 am.'],
  ['Transfers', 'The fee is 5 dinars plus 2 percent of the amount.', 'The fee is 5 dinars.'], ['Breakfast', 'Breakfast is included for guests in suites.', 'Breakfast is included for guests.'],
  ['Cards', 'Within the country transfers cost 2 dinars and abroad transfers cost 10 dinars.', 'Transfers cost 10 dinars.'], ['Rates', 'For 12 months the rate is 5 percent, then 9 percent.', 'The rate is 5 percent.'],
  ['Cards', 'Lost cards are rarely replaced free of charge.', 'Lost cards are replaced free of charge.'], ['Lounge', 'Lounge access is free for premium members.', 'Lounge access is free for members.'],
  ['الخدمات', 'الخدمة مش متاحة يوم الجمعة.', 'الخدمة متاحة يوم الجمعة.'], ['الخدمات', 'الخدمة مو متاحة يوم الجمعة.', 'الخدمة متاحة يوم الجمعة.'], ['الخدمات', 'ما يمكن استرجاع المبلغ.', 'يمكن استرجاع المبلغ.'], ['الرسوم', 'الرسوم 5 دنانير للتحويلات الدولية.', 'الرسوم 5 دنانير.'],
  ['Refunds', 'We refund your deposit.', 'You refund our deposit.'], ['Fees', 'The fee is 5 dinars.', 'The fee is 50 dinars.'], ['Fees', 'The fee is 1.5 dinars.', 'The fee is 15 dinars.'], ['Fees', 'The balance may be -5 dinars.', 'The balance may be 5 dinars.'],
  ['Fees', 'The fee is not refundable.', 'The fee is refundable.'], ['Fees', 'Only members get a refund.', 'Members get a refund.'], ['Fees', 'The fee is 5 dinars.', 'The fee is 5 dinars?'],
];
for (const [title, text, claim] of BENT) test(`another sentence than "${text}": ${claim}`, () => assert.deepEqual(unsupportedIn([{ text: claim, sources: [0] }], [{ title, text }]).map(({ kind }) => kind), ['unsupported']));

test('what is sent is the passage\'s own sentence, with every sentence it belongs together with', () => {
  const sent = (text: string, claim: string, more: Partial<Support> = {}): string | undefined => {
    const passages = [{ title: 'Notes', text, ...more }];
    assert.deepEqual(unsupportedIn([{ text: claim, sources: [0] }], passages), []);
    return quotationsOf([{ text: claim, sources: [0] }], passages)[0]?.text;
  };
  const apart = 'The garden closes at sunset. A museum ticket costs five dinars. Every bus stops near the harbour.';
  assert.equal(sent(apart, 'a MUSEUM ticket costs five dinars'), 'A museum ticket costs five dinars.');
  for (const [text, claim] of [
    ['A copy costs five dinars. This ends in May.', 'A copy costs five dinars.'], ['A copy costs five dinars. This ends in May.', 'This ends in May.'], ['A copy costs five dinars. Except on Fridays.', 'A copy costs five dinars.'],
    ['The rate is five percent for one year. Then the rate is nine percent.', 'The rate is five percent for one year.'], ['Entry to the hall is free. Not for groups.', 'Entry to the hall is free.'], ['Gold | 10 dinars | yes. Silver | 5 dinars | no.', 'Silver | 5 dinars | no.'], ['الدخول إلى القاعة مجاني. ولا يشمل ذلك المجموعات.', 'الدخول إلى القاعة مجاني.'],
    ['The desk closes at noon on Friday. The desk closes at noon on Friday, but members may ring.', 'The desk closes at noon on Friday.'], ['Der Eintritt ist frei. Gruppen zahlen aber den vollen Preis.', 'Der Eintritt ist frei.'],
  ] as const) assert.equal(sent(text, claim), text);
  // One that says more of the same thing goes along, wherever it stands.
  assert.equal(sent('Parking is free for all visitors. The garden closes at sunset. Parking at weekends costs five dinars.', 'Parking is free for all visitors.'), 'Parking is free for all visitors. Parking at weekends costs five dinars.');
  // A list stays one, also where its items are sentences of their own.
  for (const list of ['Bring these papers:\n- a passport\n- two photos', 'Bring these papers.\n- A passport.\n- Two photos.']) assert.equal(sent(list, list.replace(/\s+/g, ' ')), list);
  // What a sentence is about can stand in the heading alone.
  assert.equal(sent('The fee is 5 dinars a year.', 'The fee is 5 dinars a year.', { heading: 'Cards › Silver card' }), 'Cards › Silver card: The fee is 5 dinars a year.');
  assert.equal(sent('The silver card has a fee.', 'The silver card has a fee.', { heading: 'Notes › Silver card' }), 'The silver card has a fee.');
  assert.deepEqual(quotationsOf([{ text: 'b is the second letter', sources: [1] }, { text: 'a is the first letter', sources: [0] }, { text: 'b is the second letter', sources: [1] }], [{ title: 'A', text: 'A is the first letter.' }, { title: 'B', text: 'B is the second letter.' }]).map(({ text, sources }) => [text, sources]), [['B is the second letter.', [1]], ['A is the first letter.', [0]]]);
});
