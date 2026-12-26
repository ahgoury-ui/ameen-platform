import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJson } from '../src/json-text.js';

test('a member called __proto__ is dropped however it is written, and nothing else is', () => {
  const names = ['__proto__', '\\u005f_proto__', '__pr\\u006fto__', '\\u005F\\u005F\\u0070\\u0072\\u006F\\u0074\\u006F\\u005f\\u005f'];
  for (const name of names) {
    const read = readJson(`{"a":[{"${name}":{"admin":true},"b":1}],"\\u0063":"\\u00e9"}`);
    assert.deepEqual(read, { a: [{ b: 1 }], c: 'é' }, name);
    assert.deepEqual(Object.getOwnPropertyNames((read as any).a[0]), ['b'], name);
  }
  assert.deepEqual(readJson('{"a":[{"b":1,"proto":2}]}'), { a: [{ b: 1, proto: 2 }] });
});
