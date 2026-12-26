/** What a question asks for, and which passage may answer it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { byWords, together } from '../src/search/rank.js';
import { segmentOf } from '../src/search/segment.js';
import { askedIn } from '../src/text/asked.js';
import { marksOf } from '../src/text/marks.js';
import { Work } from '../src/search/work.js';
import { Guesses, vocabularyOf } from '../src/text/near.js';
import { sameWith } from '../src/text/same.js';
import { termsOf } from '../src/text/words.js';

/** The best passage of these texts for a question, when it may answer. */
async function told(question: string, texts: readonly string[], own: readonly (readonly string[])[] = [], heading = ''): Promise<string | undefined> {
  const same = sameWith(own);
  const segment = await segmentOf({ title: '', passages: texts.map((text) => ({ heading, text })) }, same);
  const guesses = new Guesses([segment.vocabulary, same.vocabulary]);
  const parts = askedIn(question, same, (term, word) => (segment.terms.has(term) || same.terms.has(term) ? undefined : guesses.of(term, word)));
  const [best] = [...(await byWords(parts, [{ key: 'a', segment }], new Work()))].sort((a, b) => b[1] - a[1]);
  return best && best[1] >= 0.5 ? texts[Number(best[0].split('#')[1])] : undefined;
}

const nearestOf = (term: string, word: string, lists: readonly (readonly string[])[]): string | undefined => new Guesses(lists.map(vocabularyOf)).of(term, word);
const LAMPS = 'The green lamp costs 20 AED.';
const ROWS = ['Lamp: number 7; Price: 20 AED', 'Lamp: number 20; Price: 7 AED'];

test('a word that tells the thing asked about apart, and is not there, stops the answer', async () => {
  for (const question of ['What does the green lamp cost?', 'green lamp price', 'how much is the green lamp?', 'is the green lamp free?', 'Hello, could you tell me what the green lamp costs, please']) assert.equal(await told(question, [LAMPS]), LAMPS, question);
  for (const question of ['What does the red lamp cost?', 'What does the green table cost?', 'how much is a used green lamp?', 'What does it cost to return a green lamp?', 'What does the second green lamp cost?', 'how much is it?', 'what does it cost']) assert.equal(await told(question, [LAMPS]), undefined, question);
  const arabic = 'سعر المصباح الأخضر 20 درهمًا.';
  for (const question of ['كم سعر المصباح الأخضر؟', 'بكم المصباح الاخضر', 'المصباح الأخضر بكم']) assert.equal(await told(question, [arabic]), arabic, question);
  for (const question of ['كم سعر المصباح الأحمر؟', 'بكم الطاولة الخضراء']) assert.equal(await told(question, [arabic]), undefined, question);
});

test('what is asked of a thing has to be told: a price, a length of time, an hour', async () => {
  const lamp = 'Lamps are delivered within three days.';
  assert.equal(await told('how long does delivery of lamps take?', [lamp]), lamp);
  assert.equal(await told('how much is the delivery of lamps?', [lamp]), undefined);
  const desk = 'The desk is open from 8:00 to 16:00.';
  assert.equal(await told('when does the desk close?', [desk]), desk);
  assert.equal(await told('how much is the desk?', [desk]), undefined);
  assert.equal(await told('are you open on Friday?', ['The desk is open from Sunday to Thursday.']), 'The desk is open from Sunday to Thursday.', 'who names the days tells of a day it does not name');
  assert.deepEqual(marksOf('It is free from 7:00, for two weeks.').sort(), ['#age', '#clock', '#least', '#money', '#span', '#when'].filter((mark) => mark !== '#age').sort());
  assert.deepEqual(marksOf('Meals are gluten-free.'), []);
});

test('a passage that lacks a part answers only when its vector is as near as the operator measured to be the same', () => {
  const measure = { none: 0.2, full: 0.8 };
  const scoreOf = (word: number, cosine: number) => together(new Map([['a#0', word]]), new Map([['a#0', cosine]]), measure, 1)[0]?.score ?? 0;
  // Another card is always near the one that was asked about.
  for (const cosine of [0.5, 0.7, 0.79]) assert.ok(scoreOf(0.4, cosine) < 0.5, `${cosine}`);
  assert.equal(scoreOf(0.4, 0.8), 1);
  assert.ok(scoreOf(0.6, 0.5) > 0.6, 'what holds every part only gains by it');
});

test('the parts of a question have to be told together, not one here and another there', async () => {
  const apart = 'The cellar is dry and cool.\n\nLamps cost 20 AED.';
  assert.equal(await told('what does the cellar cost?', [apart]), undefined);
  assert.equal(await told('what do lamps cost?', [apart]), apart);
  const list = 'Prices of the year:\n- a lamp: 20 AED\n- a chair: on request';
  assert.equal(await told('price of a lamp', [list]), list);
  assert.equal(await told('how long is the year of a chair', [list]), undefined);
});

test('a figure that names something is not one that counts something', async () => {
  assert.equal(await told('what does lamp number 20 cost?', ROWS), ROWS[1]);
  assert.equal(await told('what does lamp number 7 cost?', ROWS), ROWS[0]);
  assert.equal(await told('what does lamp number 8 cost?', ROWS), undefined);
  assert.equal(await told('Can I send 100,000 AED each day?', ['You can send up to 50,000 AED each day.']), 'You can send up to 50,000 AED each day.', 'a quantity may be another: that is the answer');
  assert.deepEqual(termsOf('50,000'), termsOf('50000'));
});

test('one letter too many, too few or swapped is forgiven in a long word that fits one word only', async () => {
  for (const question of ['garantee of lamps', 'guaratnee of lamps', 'guaranteee of lamps']) assert.equal(await told(question, ['The guarantee of lamps is two years.']), 'The guarantee of lamps is two years.', question);
  assert.equal(nearestOf('hors', 'horse', [['hous']]), undefined, 'a short word is another word');
  assert.equal(nearestOf('winter', 'winter', [['winner']]), undefined, 'one letter in the place of another is another word');
  assert.equal(nearestOf('platter', 'platter', [['plater', 'platers', 'flatter']]), 'plater');
  assert.equal(nearestOf('replacemen', 'replacemen', [['replacement', 'replacemend']]), undefined, 'two words fit');
  assert.equal(nearestOf('mklmn1', 'mklmn1', [['mklmn']]), undefined, 'no figure is mended');
});

test('a pack and a tenant can say which of their words are the same', async () => {
  const text = 'The Aurora plan costs 9 AED.';
  assert.equal(await told('price of the basic subscription', [text]), undefined);
  assert.equal(await told('price of the basic subscription', [text], [['basic subscription', 'Aurora plan']]), text);
  assert.equal(await told('price of the other basic', [text], [['basic subscription', 'Aurora plan']]), undefined, 'a phrase counts whole');
});

test('a thing asked about as somebody\'s, or for somebody, has to be said of them', async () => {
  const pool = 'The pool is open from 7:00 to 21:00. Children under 12 swim only with an adult.';
  for (const question of ['when does the children\'s pool open?', 'when does the kids pool open?', 'opening hours of the pool for children', 'when does the children’s pool open?']) assert.equal(await told(question, [pool]), undefined, question);
  assert.equal(await told('when does the pool open?', [pool]), pool);
  for (const own of ['The children\'s pool is open from 9:00 to 18:00.', 'The kids pool is open from 9:00 to 18:00.', 'The pool for children is open from 9:00 to 18:00.', 'The children\'s swimming pool is open from 9:00 to 18:00.']) assert.equal(await told('when does the children\'s pool open?', [own]), own, own);
  assert.equal(await told('when does the children\'s pool open?', ['The pool is open from 7:00 to 21:00, and children under 12 swim with an adult.']), undefined, 'in one sentence, and still not theirs');
  assert.equal(await told('when does the children\'s pool open?', ['Open from 9:00 to 18:00.'], [], 'Children\'s pool'), 'Open from 9:00 to 18:00.');
  const arabic = 'المسبح مفتوح من 7:00 إلى 21:00. ولا يسبح الأطفال دون 12 سنة إلا مع شخص بالغ.';
  for (const question of ['متى يفتح مسبح الأطفال؟', 'متى يفتح المسبح للأطفال؟']) assert.equal(await told(question, [arabic]), undefined, question);
  assert.equal(await told('متى يفتح مسبح الأطفال؟', ['مسبح الأطفال مفتوح من 9:00 إلى 18:00.']), 'مسبح الأطفال مفتوح من 9:00 إلى 18:00.');
});

test('a word that says which one stops the answer where only the other one is told of', async () => {
  for (const [question, text] of [
    ['what does a new card cost?', 'Replacing a lost card costs 25 AED.'], ['fee for using the card in this country', 'Using the card abroad costs 3 AED.'], ['when is check-in?', 'Check-out is until 12:00.'], ['when is check out?', 'Check in is from 15:00.'], ['when does the gym open?', 'The swimming pool opens at 7:00.'],
  ] as const) assert.equal(await told(question, [text]), undefined, question);
  assert.equal(await told('when is check-in?', ['Check in is from 15:00.']), 'Check in is from 15:00.');
});

test('a heading that names two things says neither of a paragraph that speaks of the other', async () => {
  const pool = 'The pool is open from 7:00 to 21:00.';
  assert.equal(await told('when does the gym open?', [pool], [], 'Pool and gym'), undefined);
  assert.equal(await told('when does the pool open?', [pool], [], 'Pool and gym'), pool);
  assert.equal(await told('when does the gym open?', ['Open from 7:00 to 21:00.'], [], 'Pool and gym'), 'Open from 7:00 to 21:00.');
});
