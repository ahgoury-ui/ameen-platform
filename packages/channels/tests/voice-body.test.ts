/** What a client may say of a text that was spoken, and what it sends to speak. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readChatBody, readListenBody, readSpeakBody, readStartBody } from '../src/index.js';

const sessionId = 's_0123456789012345678901';

const proof = `1767200000000.${'n'.repeat(22)}.${'m'.repeat(43)}`;

test('a text that was spoken carries the proof of it, its certainty and the question before it, and nothing else', () => {
  const read = (heard: unknown): unknown => {
    const { input, proof: given } = readChatBody({ sessionId, idempotencyKey: 'key-12345', input: { kind: 'text', text: 'yes', heard } });
    assert.equal(given, proof);
    return input;
  };
  assert.deepEqual(read({ proof, certainty: 0.9, after: 'q_1' }), { kind: 'text', text: 'yes', heard: { certainty: 0.9, after: 'q_1' } });
  assert.deepEqual(read({ proof }), { kind: 'text', text: 'yes', heard: {} });
  assert.equal(readChatBody({ sessionId, idempotencyKey: 'key-12345', input: { kind: 'text', text: 'yes' } }).proof, undefined);
  for (const bad of [{}, { certainty: 0.9 }, { proof: '' }, { proof: 1 }, { proof: 'x' }, ...[{ certainty: 1.1 }, { certainty: -1 }, { certainty: '1' }, { certainty: null }, { after: '' }, { after: 1 }, { sure: true }].map((one) => ({ proof, ...one })), 'yes', [], null]) assert.throws(() => read(bad), { code: 'validation_failed' }, JSON.stringify(bad));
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
