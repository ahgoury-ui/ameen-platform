/** Patterns of packs run as their time budget was counted: 2,000 characters, the flags `iu`, once for each pattern and text, compiled once, and other work let in between. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PATTERN_TEXT_CHARS, patternCounters } from '../src/index.js';
import { openTexts, prepareMatcher } from '../src/patterns.js';
import { piecesOf } from '../src/decompose.js';
import { SECTIONS, harness } from './harness.js';

test('a text is cut to 2,000 characters before any pattern sees it', async () => {
  assert.equal(PATTERN_TEXT_CHARS, 2000);
  const matcher = await prepareMatcher(`${'a'.repeat(1995)} needle beyond the end`, ['need', 'needl', 'beyond']);
  assert.equal(matcher.text.length, 2000);
  assert.equal(matcher.test('need'), true);
  assert.equal(matcher.test('needl'), false);
  assert.equal(matcher.test('beyond'), false);
});

test('patterns run with the flags i and u, and one that cannot be compiled matches nothing', async () => {
  const matcher = await prepareMatcher('Wo ist MEINE Bestellung? مرحبا', ['meine', '^\\p{L}+', '\\p{Script=Arabic}{3}', '(', '(mein)e']);
  assert.equal(matcher.test('meine'), true, 'without case');
  assert.equal(matcher.test('^\\p{L}+'), true, 'with Unicode properties');
  assert.equal(matcher.test('\\p{Script=Arabic}{3}'), true);
  assert.equal(matcher.test('('), false);
  assert.equal(matcher.exec('(mein)e')?.[1], 'MEIN');
});

test('a pattern with Arabic words finds them however they are spelt, and says where they stand in what was written', async () => {
  const text = 'لو سمحتم، حوّلني وأَلغِ الطلب ٥٠٠';
  const matcher = await prepareMatcher(text, ['حولني', '\\bالغ', '^لو', '\\bطلب', '(?:^| )الطلب']);
  assert.equal(matcher.text, text);
  assert.equal(matcher.exec('حولني')?.index, text.indexOf('حوّلني'));
  assert.equal(matcher.exec('\\bالغ')?.index, text.indexOf('وأَلغِ'), 'with the letter that is joined to it');
  assert.equal(matcher.exec('^لو')?.index, 0);
  assert.equal(matcher.exec('(?:^| )الطلب')?.index, text.indexOf('الطلب'), 'and not the space before it');
  assert.equal(matcher.test('\\bطلب'), false);
});

test('a value is read from what the customer wrote, letter for letter', async () => {
  const reads = 'باسم (\\S+)';
  const matcher = await prepareMatcher('احجز باسم أُسامة', [reads, 'باسم'], undefined, new Set([reads]));
  assert.equal(matcher.exec(reads)?.[1], 'أُسامة');
  assert.equal(matcher.test('باسم'), true);
});

test('a pattern runs once for a text however often it is asked for, and is compiled once for the process', async () => {
  const before = patternCounters();
  const first = await prepareMatcher('where is my order', ['unique-pattern-[a-z]+-one', 'unique-pattern-[a-z]+-one']);
  for (let asked = 0; asked < 50; asked += 1) first.test('unique-pattern-[a-z]+-one');
  for (let asked = 0; asked < 50; asked += 1) first.exec('unique-pattern-[a-z]+-one');
  assert.equal(patternCounters().executed - before.executed, 1);
  assert.equal(patternCounters().compiled - before.compiled, 1);
  const second = await prepareMatcher('another text', ['unique-pattern-[a-z]+-one']);
  second.test('unique-pattern-[a-z]+-one');
  assert.equal(patternCounters().executed - before.executed, 2, 'once more for another text');
  assert.equal(patternCounters().compiled - before.compiled, 1, 'and not compiled again');
});

test('other work is let in between groups of patterns', async () => {
  let gaveWay = 0;
  const many = Array.from({ length: 200 }, (_unused, index) => `pattern-${index}`);
  const matcher = await prepareMatcher('some text', [...many, ...many], async () => { gaveWay += 1; });
  assert.equal(gaveWay, 4, 'after every 48 patterns; what ran before does not run again');
  assert.equal(matcher.test('pattern-7'), false);
  assert.throws(() => matcher.test('never-prepared'), /not prepared/, 'no pattern runs outside the groups');
});

test('all the pieces of one message are matched within the length of one message', async () => {
  const texts = await openTexts(`${'x'.repeat(1500)} and more`, []);
  assert.equal((await texts.part('y'.repeat(400)))?.text.length, 400);
  assert.equal((await texts.part('y'.repeat(400)))?.text.length, 400, 'the same piece again costs nothing');
  assert.equal(await texts.part('z'.repeat(200)), undefined, 'beyond 2,000 characters in all nothing more is matched');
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

test('while a question is open, the patterns still run in groups that let other work in', async () => {
  // 150 further patterns on one agent: more than three groups for every text.
  const agents = (SECTIONS['agents'] as { id: string; routing: { patterns: string[]; weight: number } }[]).map((agent) => (agent.id === 'info' ? { ...agent, routing: { ...agent.routing, patterns: [...agent.routing.patterns, ...Array.from({ length: 150 }, (_unused, index) => `filler-${index}-x`)] } } : agent));
  let gaveWay = 0;
  const h = harness({ sections: { agents: agents as never }, runtime: { giveWay: async () => { gaveWay += 1; } } });
  assert.equal((await h.tell('where is my parcel')).response.status, 'needs_input');
  const before = patternCounters().executed;
  gaveWay = 0;
  // Free text while the slot is open: it is matched against every routing pattern, to see whether it is another request.
  await h.tell('it is the one from last week');
  assert.ok(patternCounters().executed - before >= 150, 'the routing patterns ran on the answer');
  assert.ok(gaveWay >= 3, `other work was let in ${gaveWay} times`);
});
