/** What a new model is watched by: when a conversation began, with each call, and each turn told once. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuntimeOptions } from '../src/index.js';
import { START, harness } from './harness.js';

test('every call to a model names the conversation and when it began; every turn is told once, and what the listener does is no concern of the customer', async () => {
  const told: Parameters<NonNullable<RuntimeOptions['onTurn']>>[] = [];
  const h = harness({ model: () => ({ structured: { choice: 'none' } }), runtime: { onTurn: (...turn) => {
    told.push(turn);
    throw new Error('a listener that fails');
  } } });
  await h.tell('hello there my friend');
  h.clock.advance(60_000);
  const { response } = await h.tell('something nobody has a rule for');
  assert.ok(response.text.length > 0);
  assert.ok(h.modelCalls.length > 0);
  const began = h.modelCalls.map(({ session }) => session);
  assert.deepEqual(new Set(began.map((session) => session?.startedAt)), new Set([START]));
  assert.equal(new Set(began.map((session) => session?.key)).size, 1);
  assert.equal(told.length, 2);
  assert.deepEqual(told[1]?.[1].session, began.at(-1));
  assert.ok((told[1]?.[1].trace.modelCalls ?? 0) > 0);
});
