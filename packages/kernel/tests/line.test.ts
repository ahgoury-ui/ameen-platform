import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, isLineId, lineId, sessionName } from '../src/index.js';

test('a line is named by letters, so that nothing in it is taken for a number, and is known as a line', () => {
  const id = lineId('whatsapp', cryptoRegistry.hash('sha-256', 'x').value);
  assert.match(id, /^line:whatsapp:[a-h]{44}$/);
  assert.notEqual(id, lineId('whatsapp', cryptoRegistry.hash('sha-256', 'y').value));
  assert.deepEqual([isLineId(id), isLineId('cust-1'), isLineId(undefined), isLineId('xline:')], [true, false, false, false]);
});

test('sessions keep the names they had', () => {
  assert.match(sessionName(cryptoRegistry, 'demo-shop', 's_1'), /^ses_[a-h]{44}$/);
});
