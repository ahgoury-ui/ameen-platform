/** Patterns of packs run as their time budget was counted: 2,000 characters, the flags `iu`, once for each pattern and text, compiled once, and other work let in between. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PATTERN_TEXT_CHARS, patternCounters } from '../src/index.js';
import { createMatcher, createMessageTexts } from '../src/patterns.js';
import { piecesOf } from '../src/decompose.js';
import { harness } from './harness.js';

test('a text is cut to 2,000 characters before any pattern sees it', () => {
  assert.equal(PATTERN_TEXT_CHARS, 2000);
  const matcher = createMatcher(`${'a'.repeat(1995)} needle beyond the end`);
  assert.equal(matcher.text.length, 2000);
  assert.equal(matcher.test('need'), true);
  assert.equal(matcher.test('needl'), false);
  assert.equal(matcher.test('beyond'), false);
});

test('patterns run with the flags i and u, and one that cannot be compiled matches nothing', () => {
  const matcher = createMatcher('Wo ist MEINE Bestellung? مرحبا');
  assert.equal(matcher.test('meine'), true, 'without case');
  assert.equal(matcher.test('^\\p{L}+'), true, 'with Unicode properties');
  assert.equal(matcher.test('\\p{Script=Arabic}{3}'), true);
  assert.equal(matcher.test('('), false);
  assert.equal(matcher.exec('(mein)e')?.[1], 'MEIN');
});

test('a pattern runs once for a text however often it is asked for, and is compiled once for the process', () => {
  const before = patternCounters();
  const first = createMatcher('where is my order');
  for (let asked = 0; asked < 50; asked += 1) first.test('unique-pattern-[a-z]+-one');
  for (let asked = 0; asked < 50; asked += 1) first.exec('unique-pattern-[a-z]+-one');
  assert.equal(patternCounters().executed - before.executed, 1);
  assert.equal(patternCounters().compiled - before.compiled, 1);
  const second = createMatcher('another text');
  second.test('unique-pattern-[a-z]+-one');
  assert.equal(patternCounters().executed - before.executed, 2, 'once more for another text');
  assert.equal(patternCounters().compiled - before.compiled, 1, 'and not compiled again');
});

test('other work is let in between groups of patterns', async () => {
  let gaveWay = 0;
  const matcher = createMatcher('some text', async () => { gaveWay += 1; });
  await matcher.prepare(Array.from({ length: 200 }, (_unused, index) => `pattern-${index}`));
  assert.equal(gaveWay, 4, 'after every 48 patterns');
  await matcher.prepare(Array.from({ length: 200 }, (_unused, index) => `pattern-${index}`));
  assert.equal(gaveWay, 4, 'what ran before does not run again');
});

test('all the pieces of one message are matched within the length of one message', () => {
  const texts = createMessageTexts(`${'x'.repeat(1500)} and more`);
  assert.equal(texts.part('y'.repeat(400))?.text.length, 400);
  assert.equal(texts.part('y'.repeat(400))?.text.length, 400, 'the same piece again costs nothing');
  assert.equal(texts.part('z'.repeat(200)), undefined, 'beyond 2,000 characters in all nothing more is matched');
  assert.deepEqual(piecesOf('show my orders and cancel the last one then tell me the hours', 4), ['show my orders', 'cancel the last one', 'tell me the hours']);
  assert.deepEqual(piecesOf('a and b and c and d and e', 4), [], 'more pieces than a message may hold: not divided');
});

test('a whole turn runs each routing pattern at most once for each text of the message', async () => {
  const h = harness();
  const before = patternCounters();
  await h.tell('where is order ab-1001');
  const ran = patternCounters().executed - before.executed;
  // The stand-in pack has 30 different patterns for routing and slots; one message, one text.
  assert.ok(ran > 0 && ran <= 30, `${ran} runs`);
  const again = patternCounters();
  await h.tell('where is order ab-1001', { sessionId: 's-2' });
  assert.equal(patternCounters().compiled - again.compiled, 0, 'nothing is compiled for the second message');
});
