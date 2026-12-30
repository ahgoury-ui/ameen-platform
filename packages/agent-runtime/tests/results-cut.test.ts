/**
 * A result that is one long text is cut for the answer where nothing is halved, and says that it goes on; a result of
 * fields that is cut at a line says so too. And addresses of pages and of mail are found as the one pattern found them
 * that is no longer run, because a long row took it a time that grew with the square.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidence } from '../src/grounding/evidence.js';
import { linksIn } from '../src/grounding/links.js';
import { read } from '../src/grounding/reader.js';
import { verifyGrounding } from '../src/grounding/verifier.js';
import { guardOutput } from '../src/guards.js';
import { textOfResult } from '../src/render.js';
import { wholeStart } from '../src/text.js';
import { ACTIONS, harness } from './harness.js';

const HOURS = ACTIONS.find(({ id }) => id === 'info.hours') as (typeof ACTIONS)[number];
const told = (result: Parameters<typeof textOfResult>[1]): string => textOfResult(HOURS, result, 'en');
const guard = (text: string): string | undefined => guardOutput(text, { systemTexts: [], knownDigits: new Set(), tokens: [] })?.category;
/** A published test number, as cards are printed. */
const CARD = '4111 1111 1111 1111';
const words = (count: number): string => Array.from({ length: count }, (_, at) => `word${'abcdefghij'[at % 10]}`).join(' ');

test('a result that is one text is told whole while it is short, and cut with the sign that it goes on when it is long', () => {
  assert.equal(told('Open from nine to six.'), 'Opening hours: Open from nine to six.');
  assert.equal(told('x'.repeat(1500)), `Opening hours: ${'x'.repeat(1500)}`);
  const long = told(words(60000));
  assert.ok(long.length <= 'Opening hours: '.length + 1501 && long.endsWith('…'), `${long.length} characters`);
  assert.match(long, / word[a-j]…$/, 'cut at the end of a word');
  // In another language of the result, the same.
  assert.ok(told({ en: words(60000), ar: 'نص' }).endsWith('…'));
  assert.equal(textOfResult(HOURS, { en: words(60000), ar: 'نص قصير' }, 'ar'), 'Opening hours: نص قصير');
});

test('the cut halves nothing: no run without a space, no pair of surrogates, no number in groups, nothing of the form of a secret', () => {
  assert.equal(told('x'.repeat(262000)), 'Opening hours: …', 'one run that is longer than the room is not shown in part');
  assert.equal(told('😀'.repeat(800)), 'Opening hours: …');
  assert.equal(wholeStart(`${'😀 '.repeat(499)}😀😀😀`, 1500).endsWith('😀 '), true);
  for (let before = 1470; before <= 1505; before += 1) {
    const lead = `${'a '.repeat(before / 2)}${before % 2 === 1 ? ' ' : ''}`;
    for (const [what, thing, part] of [['a card number', CARD, /\d/], ['a card number with dashes', CARD.replaceAll(' ', '-'), /\d/], ['a card number with two signs between its groups', CARD.replaceAll(' ', ' - '), /\d/], ['a secret', 'password = hunter2hunter2', /hunter/], ['a token', `eyJ${'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(8)}`, /eyJ/]] as const) {
      const said = told(`${lead}${thing} and ${words(400)}`);
      const whole = said.includes(thing);
      assert.ok(whole || !part.test(said), `${what} from character ${lead.length}: ${said.slice(-40)}`);
      if (whole) assert.notEqual(guard(said), undefined, `${what} that is shown whole is seen by the guard`);
    }
  }
});

test('a result of fields that is cut at a line says that it goes on, also where its first line is too long', () => {
  const short = told({ open: '09:00', close: '18:00' });
  assert.equal(short, 'Opening hours\nOpen: 09:00\nClose: 18:00');
  const many = told(Object.fromEntries(Array.from({ length: 400 }, (_, at) => [`field${at}`, `value ${at}`])));
  assert.ok(many.length <= 1502 && many.endsWith('\n…') && many.includes('Field0: value 0'), many.slice(-30));
  assert.equal(told({ note: 'x'.repeat(5000), close: '18:00' }), 'Opening hours\n…');
  assert.equal(told({}), 'Done: Opening hours.');
  // The sign states nothing: an answer with it is grounded as it was without.
  const evidence = createEvidence();
  evidence.add({ open: '09:00' });
  assert.equal(verifyGrounding('Open: 09:00\n…', evidence).grounded, true);
});

test('a long text is cut at the end of a sentence or of a line where the room holds one, and otherwise not behind a figure or a word for a number: what is shown is grounded', () => {
  const VALUES = ['on 5 January 2026', 'for 5 million dirhams', 'at 10:30 pm', 'of twenty five thousand items', 'by 3 thousand five hundred', 'في ٥ يناير ٢٠٢٦', 'بعد خمسة آلاف يوم', 'on January 5, 2026 at 9:15', 'about 12 345 678 pieces'];
  const shownOf = (text: string): string => told(text).slice('Opening hours: '.length);
  const grounded = (text: string): readonly unknown[] => {
    const evidence = createEvidence();
    evidence.add(text);
    return verifyGrounding(shownOf(text), evidence).problems;
  };
  let [cuts, atSentence] = [0, 0];
  for (const value of VALUES) for (let before = 1440; before <= 1500; before += 3) {
    // Prose without the end of a sentence: the cut falls into the value, or beside it.
    const bare = `${'the parcel is on its way and '.repeat(60).slice(0, before)} ${value} and ${words(300)}`;
    assert.deepEqual(grounded(bare), [], `${value} from character ${before}: …${shownOf(bare).slice(-40)}`);
    cuts += Number(shownOf(bare).endsWith('…'));
    // Prose in sentences, in Latin and in Arabic signs: the last whole sentence ends what is shown.
    for (const stop of ['. ', '! ', '؟ ', '\n']) {
      const prose = `${`The parcel is on its way${stop}`.repeat(60).slice(0, before)} It comes ${value}${stop}${words(300)}`;
      const shown = shownOf(prose);
      assert.deepEqual(grounded(prose), [], `${value} from character ${before}: …${shown.slice(-40)}`);
      assert.match(shown, /(?:way|\p{N}|يوم|items|hundred|pieces|pm|dirhams)[.!؟]?…$/u, shown.slice(-40));
      atSentence += 1;
    }
  }
  assert.ok(cuts === VALUES.length * 21 && atSentence === VALUES.length * 21 * 4, `${cuts} cuts`);
  // A number in groups with a full stop and a space between its groups is no end of a sentence.
  assert.doesNotMatch(told(`${'a '.repeat(740)}4111. 1111. 1111. 1111. ${words(300)}`), /4111/);
});

const STATUS = 'The order status: the parcel is on its way. ';
const asked = (result: Parameters<typeof textOfResult>[1]) => harness({ results: { 'orders.status': result } }).tell('where is my order ab-1001');

test('through the engine: of a result that is one long text the answer and the card of the pack hold the same start and never the rest: a secret or a token behind the cut does not leave', async () => {
  for (const [what, secret] of [['a secret', 'password: hunter2hunter2'], ['a token', `eyJ${'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(8)}`]] as const) {
    for (const [form, result] of [['a text', `${STATUS.repeat(70)} ${secret}`], ['a text in languages', { en: `${STATUS.repeat(70)} ${secret}`, ar: `${'الطلب في الطريق. '.repeat(120)} ${secret}` }]] as const) {
      const { response, trace } = await asked(result);
      const [card] = response.ui;
      const shown = `${STATUS.repeat(34).trimEnd()}…`;
      assert.deepEqual([response.status, trace?.guard, response.ui.length, card?.component], ['answered', undefined, 1, 'order_card'], `${what} in ${form}`);
      assert.equal(response.text, `Order status: ${shown}`, `${what} in ${form}`);
      assert.deepEqual([card?.props, card?.fallbackText], [form === 'a text' ? { value: shown } : { en: shown }, response.text], `${what} in ${form}`);
      assert.doesNotMatch(JSON.stringify(response), /hunter2|eyJ/, `${what} in ${form}`);
    }
    // Before the cut it is seen: the guard holds the answer back, and the card with it.
    const seen = await asked(`${STATUS} ${secret} ${STATUS.repeat(70)}`);
    assert.deepEqual([seen.trace?.guard, seen.response.ui.length, seen.response.text], ['secret', 0, 'Here is what I found.'], what);
  }
  // A short text, and a result of fields, go to the card as they came.
  assert.deepEqual((await asked(STATUS.trim())).response.ui[0]?.props, { value: STATUS.trim() });
  assert.deepEqual((await asked({ en: STATUS.trim(), ar: 'الطلب في الطريق.' })).response.ui[0]?.props, { en: STATUS.trim(), ar: 'الطلب في الطريق.' });
  assert.deepEqual((await asked({ state: 'shipped' })).response.ui[0]?.props, { state: 'shipped' });
});

test('through the engine: a result that is one text of 262,000 characters is taken in and answered at once, whatever it repeats, with its start and the sign that it goes on', async () => {
  for (const unit of ['1 9 ', 'eyJ-', 'a.b', '12/27 ', 'word ']) {
    const h = harness({ results: { 'info.hours': `Opening hours ${unit.repeat(262000 / unit.length)}` } });
    const began = performance.now();
    const { response, trace } = await h.tell('when are you open');
    const took = performance.now() - began;
    assert.ok(took < 5000, `a row of ${unit}: ${Math.round(took)} ms`);
    assert.deepEqual([response.status, trace?.routes.map(({ action, outcome }) => [action, outcome]), trace?.grounding], ['answered', [['info.hours', 'answered']], 'template'], unit);
    assert.ok(response.text.startsWith('Opening hours: Opening hours') && response.text.endsWith('…') && response.text.length < 1600, `a row of ${unit}: ${response.text.length} characters, ${response.text.slice(0, 40)}`);
    // A row without a space is not shown in part, and neither is a row of figures, which may all be one value; a row of words is shown for most of the room.
    assert.equal(response.text.length > 1400, unit === 'word ', `a row of ${unit}: ${response.text.length} characters`);
  }
});

/** The pattern that found addresses before, copied and never changed. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu;
const found = (text: string): string[] => linksIn(text).map((link) => `${link.index}:${link.text}`);

test('addresses of pages and of mail are found where the pattern found them, and nowhere else', () => {
  const EXAMPLES: readonly (readonly [string, readonly string[]])[] = [
    ['Write to a.b+c@host.demo.example. Or see www.demo.example/x, https://demo.example/a?b=1).', ['a.b+c@host.demo.example', 'www.demo.example/x,', 'https://demo.example/a?b=1']],
    // No name behind the dot, no dot, nothing before the @, no word before it, a second @ behind an address, a dash at the end of a name.
    ['a@b a@b..c @x.y +-@x.y a@b.c@d.e x.-a@b-.c-. http:// www.', ['a@b.c', 'x.-a@b-.c-']],
    // An address of mail that begins before the address of a page is the one that is found; behind it the next is looked for.
    ['x.www.@a.b.www.c/d and name@www.a.b', ['x.www.@a.b.www.c', 'name@www.a.b']],
    ['mail@a.b/http://c.d', ['mail@a.b', 'http://c.d']],
  ];
  for (const [text, addresses] of EXAMPLES) {
    assert.deepEqual(linksIn(text).map((link) => link.text), addresses, text);
    assert.deepEqual(found(text), [...text.matchAll(LINK)].map((match) => `${match.index}:${match[0]}`), text);
  }
  let seed = 7;
  const random = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const pieces = ['a', 'b', 'K', 'ſ', 'é', '1', '.', '.', '+', '-', '_', '@', '@', '@', ' ', ' ', '\n', '/', ':', ')', ']', '<', '"', ',', '!', 'www.', 'WWW.', 'http://', 'https://', 'HTTP://', 'http:/', 'x.y', 'a@b.c', '😀', 'ا'];
  let [withLinks, texts] = [0, 0];
  for (; texts < 200000; texts += 1) {
    let text = '';
    for (let count = 1 + Math.floor(random() * 24); count > 0; count -= 1) text += pieces[Math.floor(random() * pieces.length)];
    const was = [...text.matchAll(LINK)].map((match) => `${match.index}:${match[0]}`);
    withLinks += Number(was.length > 0);
    assert.deepEqual(found(text), was, JSON.stringify(text));
  }
  assert.ok(withLinks > 50000, `${withLinks} of ${texts} texts hold an address`);
});

test('what the reader makes of a row is what it made of it before: an address, a figure with signs behind it, a figure with words for its size', () => {
  const items = (text: string): unknown[] => read(text).items.map((item) => [item.kind, 'value' in item ? item.value : '', item.raw]);
  assert.deepEqual(items('See http://demo.example/a/..!?'), [['word', 'see', 'See'], ['link', 'http://demo.example/a/', 'http://demo.example/a/']]);
  assert.deepEqual(items("(250)...!? Ali's 1.5000 0.50"), [['number', '250', '(250)...!?'], ['word', 'ali', 'Ali'], ['number', '1.5', '1.5000'], ['number', '0.5', '0.50']]);
  assert.deepEqual(items('5 million million and 2.5 thousand hundred'), [['number', '5000000000000', '5 million million'], ['word', 'and', 'and'], ['number', '250000', '2.5 thousand hundred']]);
  const evidence = createEvidence();
  evidence.add({ contact: 'help@demo.example', page: 'https://demo.example/returns///', on: ['2026-12-28', '2026-12-28'] });
  assert.equal(verifyGrounding('help@demo.example https://demo.example/returns/ 28 December', evidence).grounded, true);
  assert.deepEqual(verifyGrounding('other@demo.example', evidence).problems.map(({ kind }) => kind), ['link']);
});
