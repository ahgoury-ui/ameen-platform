/**
 * A result of an action of the largest size that is read (256 KB) is taken in as evidence, and answered with, in a
 * time that grows with its length. Both run in the node's one thread, so a result that took seconds would hold up
 * every tenant. The limits are generous: what they catch is growth with the square.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidence } from '../src/grounding/evidence.js';
import { verifyGrounding } from '../src/grounding/verifier.js';
import { guardOutput } from '../src/guards.js';
import { textOfResult } from '../src/render.js';
import { ACTIONS } from './harness.js';

const RESULT = 256 * 1024;
const filled = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

/** Texts of a size made to cost the most: rows of one thing that a pattern or a loop of the reader began again at. */
function hostile(size: number): Map<string, string> {
  const texts = new Map<string, string>();
  for (const unit of ['a.b', 'eyJ-', 'a.b.', 'a+b-', 'x_']) {
    texts.set(`a row of ${unit}`, filled(unit, size));
    texts.set(`a row of ${unit} before an address of mail`, `${filled(unit, size)}@host.example`);
    texts.set(`a row of ${unit} behind an @`, `name@${filled(unit, size)}`);
  }
  for (const sign of ['.', ',', ':', ';', '!', ')', '’', '…']) {
    texts.set(`a figure, a row of ${sign}, a letter`, `1${filled(sign, size)}x`);
    texts.set(`an address, a row of ${sign}, a letter`, `http://demo.example/${filled(sign, size)}x`);
  }
  texts.set('an address, a row of slashes, a letter', `http://demo.example${filled('/', size)}x`);
  texts.set('a fraction of zeros with a one behind them', `1.${filled('0', size)}1`);
  texts.set('a figure and a row of words for a million', `5 ${filled('million ', size)}`);
  texts.set('a figure and a row of words for a thousand, in Arabic', `5 ${filled('ألف ', size)}`);
  for (const unit of ['a@b.c ', 'www.a ', '@x.www.', '2026-01-05 ', '5/1/2026 ', '5 January 2026 ', 'January 5 ', '10:30 ', '7pm ', '2026-01-05T10:30 ', '1 9 ', '12 345 ', '1. ']) {
    texts.set(`a row of ${unit}`, filled(unit, size));
  }
  let dates = '';
  for (let day = 0; dates.length < size; day += 1) dates += `${1 + (day % 28)}/${1 + (day % 12)}/${1900 + (day % 400)} `;
  texts.set('a row of dates that are all different', dates);
  texts.set('a row of addresses of both kinds behind a word', `خمسة ${filled('@x.www.', size)}`);
  return texts;
}

/** How long a text takes. A computer that was busy with something else makes one reading long and not three: a long one is taken again, and the shortest counts. */
function timeOf(read: () => unknown, long: number): number {
  let shortest = Infinity;
  for (let reading = 0; reading < 3 && shortest > long; reading += 1) {
    const began = performance.now();
    read();
    shortest = Math.min(shortest, performance.now() - began);
  }
  return shortest;
}

/** The slowest of the texts, and how long it took. */
function slowest(size: number, read: (text: string) => unknown): { readonly name: string; readonly took: number; readonly all: number } {
  let [name, took, all] = ['', 0, 0];
  for (const [what, text] of hostile(size)) {
    const spent = timeOf(() => read(text), Math.max(took, 500));
    all += spent;
    if (spent > took) [name, took] = [what, spent];
  }
  return { name, took, all };
}

test('a result of the largest size that is read is taken in as evidence in a time that grows with its length, whatever it repeats', () => {
  const add = (text: string): void => createEvidence().add({ note: text });
  const quarter = slowest(RESULT / 4, add);
  const whole = slowest(RESULT, add);
  assert.ok(whole.took < 3000, `${whole.name}: ${Math.round(whole.took)} ms for ${RESULT} characters`);
  // Four times the text takes about four times as long, and not sixteen times: twelve leaves room for a busy computer.
  assert.ok(whole.all < 12 * Math.max(quarter.all, 50), `all texts: ${Math.round(quarter.all)} ms at a quarter, ${Math.round(whole.all)} ms whole`);
});

test('a result that is one text of the largest size is answered with, and the answer is checked, in milliseconds', () => {
  const action = ACTIONS.find(({ id }) => id === 'info.hours') as (typeof ACTIONS)[number];
  const answer = (text: string): void => {
    const evidence = createEvidence();
    const said = textOfResult(action, text, 'en');
    guardOutput(said, { systemTexts: ['You are the assistant of a demo shop and you answer briefly.'], knownDigits: new Set(), tokens: [] });
    verifyGrounding(said, evidence);
  };
  const { name, took } = slowest(RESULT, answer);
  assert.ok(took < 250, `${name}: ${Math.round(took)} ms for ${RESULT} characters`);
});
