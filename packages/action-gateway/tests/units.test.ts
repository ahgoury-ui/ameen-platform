/** Pointers, mappings and masks on their own. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, canonicalJson, type JsonValue } from '@ameen/kernel';
import { applyMapping, compileMapping } from '../src/mapping.js';
import { applyMasks, compileMasks } from '../src/mask.js';
import { getAt, parsePointer } from '../src/pointer.js';
import { createBreaker } from '../src/breaker.js';

const invalid = { code: 'validation_failed' } as const;

test('a pointer reads own members only and never names a prototype', () => {
  const value: JsonValue = { a: { 'b/c': [10, { 'd~e': 'x' }] }, '': 'empty', list: ['zero'] };
  assert.equal(getAt(value, parsePointer('/a/b~1c/1/d~0e')), 'x');
  assert.equal(getAt(value, parsePointer('/a/b~1c/0')), 10);
  assert.equal(getAt(value, parsePointer('/')), 'empty');
  assert.deepEqual(getAt(value, parsePointer('')), value);
  for (const missing of ['/a/x', '/a/b~1c/2', '/a/b~1c/01', '/a/b~1c/-1', '/list/length', '/a/toString', '/a/hasOwnProperty']) assert.equal(getAt(value, parsePointer(missing)), undefined, missing);
  for (const bad of ['a', 'a/b', '/__proto__/x', '/a/constructor', '/prototype', '/a~2', '/a~', 7, null, `/${'a/'.repeat(20)}`, `/${'a'.repeat(600)}`]) assert.throws(() => parsePointer(bad), invalid, String(bad));
});

test('a mapping writes values, templates and constants to places, and nothing else', () => {
  const mapping = compileMapping([
    { to: '/path/id', from: '/orderId' },
    { to: '/body/amount/value', from: '/total' },
    { to: '/body/note', template: 'Order {{/orderId}}: {{/total}} {{/currency}}' },
    { to: '/body/channel', value: 'assistant' },
    { to: '/body/flags', value: { urgent: false } },
    { to: '/body/absent', from: '/nothing' },
    { to: '/body/partial', template: 'x {{/nothing}}' },
    { to: '/body/nothing', from: '/empty' },
    { to: '/body/zero', from: '/zero' },
  ]);
  const source = { orderId: 'o-1', total: '12.50', currency: 'AED', empty: null, zero: 0 };
  assert.deepEqual(applyMapping(mapping, source), { path: { id: 'o-1' }, body: { amount: { value: '12.50' }, note: 'Order o-1: 12.50 AED', channel: 'assistant', flags: { urgent: false }, zero: 0 } });
  assert.deepEqual(source, { orderId: 'o-1', total: '12.50', currency: 'AED', empty: null, zero: 0 }, 'the source is not changed');
  // What a mapping produces does not share anything with what it read.
  const copied = applyMapping(compileMapping([{ to: '/copy', from: '/nested' }]), { nested: { list: [1] } });
  assert.deepEqual(copied, { copy: { list: [1] } });
});

test('a template is literal text and pointers: no code, no nesting, single values only', () => {
  // Whatever a value contains, it is text in the result: a placeholder inside a value is not read again.
  const mapping = compileMapping([{ to: '/text', template: 'a {{/x}} b' }]);
  assert.deepEqual(applyMapping(mapping, { x: '{{/secret}}', secret: 's3' }), { text: 'a {{/secret}} b' });
  assert.throws(() => applyMapping(mapping, { x: { y: 1 } }), invalid);
  assert.throws(() => applyMapping(mapping, { x: ['a'] }), invalid);
  assert.throws(() => applyMapping(compileMapping([{ to: '/t', template: '{{/x}}{{/x}}{{/x}}' }]), { x: 'y'.repeat(4000) }), invalid);

  const bad: readonly unknown[] = [
    [{ to: '/a', template: 'x {{/y' }], [{ to: '/a', template: 'x {{}} y' }], [{ to: '/a', template: 'x }} y' }], [{ to: '/a', template: '{{y}}' }], [{ to: '/a', template: '{{/__proto__}}' }], [{ to: '/a', template: 7 }],
    [{ to: '/a' }], [{ to: '/a', from: '/b', value: 1 }], [{ to: '', from: '/b' }], [{ to: 'a', from: '/b' }], [{ to: '/a', from: '/b', eval: 'x' }], [{ to: '/constructor/prototype/x', value: 1 }], ['rule'], 'rules', Array.from({ length: 65 }, () => ({ to: '/a', value: 1 })),
  ];
  for (const rules of bad) assert.throws(() => compileMapping(rules), invalid, JSON.stringify(rules).slice(0, 60));
  // A place that cannot hold a member is a mistake of the mapping.
  assert.throws(() => applyMapping(compileMapping([{ to: '/a', value: 'text' }, { to: '/a/b', value: 1 }]), {}), invalid);
  assert.equal(({} as { x?: unknown }).x, undefined, 'nothing reached a prototype');
});

test('masks hide by dropping, redacting, keeping an end, or replacing with a digest, wherever the path points', () => {
  const masks = compileMasks([
    { path: '/card', strategy: 'partial', keepLast: 4 },
    { path: '/short', strategy: 'partial', keepLast: 4 },
    { path: '/number', strategy: 'partial', keepLast: 2 },
    { path: '/email', strategy: 'redact' },
    { path: '/secret', strategy: 'drop' },
    { path: '/id', strategy: 'hash' },
    { path: '/items/*/owner/name', strategy: 'redact' },
    { path: '/items/1/tags/0', strategy: 'drop' },
    { path: '/accounts/*/iban', strategy: 'partial' },
    { path: '/object', strategy: 'partial' },
    { path: '/not/there', strategy: 'redact' },
  ]);
  const value = {
    card: '4111111111111111', short: '1234567', number: 987654, email: 'a@b.example', secret: 'x', id: 'cust-7', keep: 'visible',
    items: [{ owner: { name: 'A', city: 'X' } }, { owner: { name: 'B' }, tags: ['private', 'public'] }, 'text'],
    accounts: { main: { iban: 'AE070331234567890123456' }, other: { iban: 'AE12', label: 'y' } },
    object: { deep: 'value' },
  };
  const before = structuredClone(value);
  assert.deepEqual(applyMasks(cryptoRegistry, masks, value), {
    card: '****1111', short: '[redacted]', number: '****54', email: '[redacted]', id: cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', canonicalJson('cust-7'))), keep: 'visible',
    items: [{ owner: { name: '[redacted]', city: 'X' } }, { owner: { name: '[redacted]' }, tags: ['public'] }, 'text'],
    accounts: { main: { iban: '****3456' }, other: { iban: '[redacted]', label: 'y' } },
    object: '[redacted]',
  });
  assert.deepEqual(value, before, 'the unmasked value is not changed');
  for (const rules of [[{ path: '', strategy: 'drop' }], [{ path: 'card', strategy: 'drop' }], [{ path: '/a', strategy: 'show' }], [{ path: '/a', strategy: 'partial', keepLast: 0 }], [{ path: '/a', strategy: 'partial', keepLast: 99 }], [{ path: '/a', strategy: 'drop', when: 'x' }], [{ path: '/__proto__', strategy: 'drop' }], 'x', [null]]) {
    assert.throws(() => compileMasks(rules), invalid, JSON.stringify(rules));
  }
});

test('a circuit opens after failures in a row, lets one call try after the pause, and forgets on success', () => {
  let now = 0;
  const breaker = createBreaker({ now: () => now }, 2, 1000);
  assert.equal(breaker.allow('a'), true);
  breaker.failure('a');
  breaker.success('a');
  breaker.failure('a');
  assert.equal(breaker.allow('a'), true, 'a success in between starts the count again');
  breaker.failure('a');
  assert.equal(breaker.allow('a'), false);
  assert.equal(breaker.allow('b'), true, 'another circuit is its own');
  now = 999;
  assert.equal(breaker.allow('a'), false);
  now = 1000;
  assert.equal(breaker.allow('a'), true, 'one trial');
  assert.equal(breaker.allow('a'), false, 'and only one');
  // A trial nobody reports on does not hold the circuit shut for ever.
  now = 2000;
  assert.equal(breaker.allow('a'), true);
  breaker.failure('a');
  assert.equal(breaker.allow('a'), false);
  now = 3000;
  assert.equal(breaker.allow('a'), true);
  breaker.success('a');
  assert.equal(breaker.allow('a'), true);
  assert.equal(breaker.allow('a'), true);
});
