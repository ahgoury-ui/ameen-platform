/** Arabic is brought into one spelling in one place, so that a pattern names a word and nothing about how it is written. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arabicPattern, matchableArabic } from '../src/index.js';

const matches = (pattern: string, text: string): boolean => new RegExp(arabicPattern(pattern) ?? pattern, 'iu').test(matchableArabic(text)?.text ?? text);

test('marks, tatweel, forms of alif and the last letter do not part a word from its pattern, whichever of the two has them', () => {
  for (const [pattern, text] of [
    ['حولني', 'حوّلني'], ['حوّلني', 'حولني'], ['ضي[عّ]', 'ضيّعت'], ['حوّ?لني', 'حولني'], ['كارت', 'كــارت'], ['[أا]بلغ', 'أبلغ'], ['أبلغ', 'ابلغ'], ['ابلغ', 'أبلغ'], ['هوية', 'هويه'], ['على', 'علي'],
    ['ضاعت', '\uFEBF\uFE8E\uFECB\uFE96'], ['ضاعت', '\u200Fضا\u200Eعت'],
  ] as const) assert.ok(matches(pattern, text), `${pattern} in ${text}`);
});

test('\\b before an Arabic word is where it begins, with or without a joined "and" or "so", and behind any other sign', () => {
  for (const text of ['ضاعت', 'وضاعت', 'فضاعت', 'بطاقتي ضاعت', 'بطاقتي وضاعت', 'بطاقتي،ضاعت', 'بطاقتي(ضاعت)', '«ضاعت»', 'card:ضاعت', 'أمس\nضاعت']) for (const pattern of ['\\bضاعت', '\\b(?:طاحت|ضاعت)', '\\b[طض]اعت', '\\b(ضاعت)']) assert.ok(matches(pattern, text), `${pattern} in ${text}`);
  for (const text of ['بضاعت', 'بطاقتي بضاعت', 'والبضاعت']) assert.equal(matches('\\bضاعت', text), false, text);
  // A word that begins with such a letter itself stays whole.
  for (const word of ['وقع', 'وصل', 'فقدت', 'فيه']) for (const text of [word, `و${word}`, `ثم ${word}`]) assert.ok(matches(`\\b${word}`, text), text);
});

test('a pattern written before means what it meant', () => {
  for (const [pattern, text, found] of [
    ['^ضاعت', 'ضاعت بطاقتي', true], ['^ضاعت', 'بطاقتي ضاعت', false], ['(?:^| )ضاعت$', 'ضاعت', true], ['(?:^|[^ا] )لقيت', 'ما لقيت', false], ['^[^ب]', 'بطاقتي', false], ['ضاعت،بطاقتي', 'ضاعت،بطاقتي', true], ['\\^ضاعت', '^ضاعت', true],
    ['\\\\bضاعت', '\\bضاعت', true], ['[\\]ض]اعت', 'ضاعت', true],
  ] as const) assert.equal(matches(pattern, text), found, `${pattern} in ${text}`);
  // No Arabic letter, or a class that reaches from one to another: run on the text as it was written.
  for (const pattern of ['\\bcard\\b', '^\\p{L}+', '[ا-ي]{3}', '\\u0628']) assert.equal(arabicPattern(pattern), undefined, pattern);
  assert.equal(matchableArabic('Wo ist MEINE Bestellung?'), undefined);
});

test('each character of a prepared text has its place in the written one', () => {
  const written = '😀 حوّلني الى ﷲ ok';
  const { text, at } = matchableArabic(written) ?? assert.fail('it is Arabic');
  assert.equal(at.length, text.length);
  assert.equal(text, ' 😀 حولني الي الله ok');
  for (const letter of ['ل', 'ن', '😀', 'o', 'k']) assert.ok(written.startsWith(letter, at[text.indexOf(letter)]), letter);
  assert.equal(at[text.indexOf('الله')], written.indexOf('ﷲ'));
});
