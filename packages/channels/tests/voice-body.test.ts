/** What a client may say of a text that was spoken, and what it sends to speak. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readChatBody, readListenBody, readSpeakBody, readStartBody } from '../src/index.js';

const sessionId = 's_0123456789012345678901';

test('a text that was spoken carries its certainty and the question before it, and nothing else', () => {
  const read = (heard: unknown): unknown => readChatBody({ sessionId, idempotencyKey: 'key-12345', input: { kind: 'text', text: 'yes', heard } }).input;
  assert.deepEqual(read({ certainty: 0.9, after: 'q_1' }), { kind: 'text', text: 'yes', heard: { certainty: 0.9, after: 'q_1' } });
  assert.deepEqual(read({}), { kind: 'text', text: 'yes', heard: {} });
  for (const bad of [{ certainty: 1.1 }, { certainty: -1 }, { certainty: '1' }, { certainty: null }, { after: '' }, { after: 1 }, { sure: true }, 'yes', [], null]) assert.throws(() => read(bad), { code: 'validation_failed' }, JSON.stringify(bad));
  assert.throws(() => readChatBody({ sessionId, idempotencyKey: 'key-12345', input: { kind: 'ui_action', actionId: 'confirm', heard: {} } }), { code: 'validation_failed' });
});

test('the bodies of the voice are read whole or refused', () => {
  assert.deepEqual(readStartBody({ sessionId, version: '1' }), { sessionId, version: '1' });
  assert.deepEqual([...readListenBody({ sessionId, sound: 'AQID' }).sound], [1, 2, 3]);
  assert.deepEqual(readSpeakBody({ sessionId, turnId: 'turn_1', locale: 'ar' }), { sessionId, locale: 'ar', what: { turnId: 'turn_1', part: 0 } });
  assert.deepEqual(readSpeakBody({ sessionId, say: 'working' }).what, { say: 'working' });
  for (const bad of [{ sessionId }, { sessionId, sound: '' }, { sessionId, sound: 'AQI' }, { sessionId, sound: 'AQ=D' }, { sessionId, sound: 'AQID', text: 'x' }]) assert.throws(() => readListenBody(bad), { code: 'validation_failed' }, JSON.stringify(bad));
  assert.throws(() => readStartBody({ sessionId, version: '1', agreed: true }), { code: 'validation_failed' });
  assert.throws(() => readSpeakBody({ sessionId, text: 'say this' }), { code: 'validation_failed' });
});
