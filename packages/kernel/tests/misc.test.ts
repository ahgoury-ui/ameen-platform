import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import {
  PlatformError,
  SecretValue,
  autonomyAllows,
  autonomyRank,
  canonicalJson,
  createIdGenerator,
  createManualClock,
  isRegionAllowed,
  isoTimestamp,
  lowestAutonomy,
  parseRegionTag,
  systemClock,
  cryptoRegistry,
  type ResidencyPolicy,
} from '../src/index.js';
import { assertCode } from './helpers.js';

test('canonical JSON: one text per value, whatever the key order', () => {
  const left = canonicalJson({ b: [1, { z: null, a: 'x' }], a: 1.5, c: 'é"\n', skip: undefined });
  const right = canonicalJson({ c: 'é"\n', a: 1.5, b: [1, { a: 'x', z: null }] });
  assert.equal(left, right);
  assert.equal(left, '{"a":1.5,"b":[1,{"a":"x","z":null}],"c":"é\\"\\n"}');
  assert.equal(canonicalJson([]), '[]');
  assert.equal(canonicalJson({}), '{}');
  assert.equal(canonicalJson(1e21), '1e+21');
  assert.equal(canonicalJson(-0), '0');
  assert.deepEqual(cryptoRegistry.hash('sha-256', left), cryptoRegistry.hash('sha-256', right));
});

test('canonical JSON refuses what JSON cannot carry faithfully', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  for (const bad of [undefined, Number.NaN, Infinity, 10n, () => 1, Symbol('s'), new Date(0), new Map(), [undefined], { a: [Number.NaN] }, cyclic]) {
    assertCode(() => canonicalJson(bad), 'validation_failed', inspect(bad));
  }
});

test('secret values do not leak through printing, JSON or inspection', () => {
  const secret = new SecretValue('hunter2');
  assert.equal(secret.reveal(), 'hunter2');
  for (const shown of [`${secret}`, String(secret), JSON.stringify({ secret }), inspect(secret), inspect({ nested: { secret } }, { depth: 5 })]) {
    assert.doesNotMatch(shown, /hunter2/);
    assert.match(shown, /\[secret\]/);
  }
  assert.deepEqual(Object.keys(secret), []);
});

test('ids: sortable by time, unique, prefixed, and built on the injected clock and random source', () => {
  const clock = createManualClock(Date.UTC(2026, 11, 23));
  const ids = createIdGenerator({ clock });
  const first = ids.next();
  assert.match(first, /^[0-9a-hjkmnp-tv-z]{26}$/);
  clock.advance(1);
  const second = ids.next();
  assert.ok(second > first);
  assert.equal(first.slice(0, 9), second.slice(0, 9));
  assert.match(ids.next('rcpt'), /^rcpt_[0-9a-hjkmnp-tv-z]{26}$/);
  assert.equal(new Set(Array.from({ length: 500 }, () => ids.next())).size, 500);
  assertCode(() => ids.next('Bad Prefix'), 'validation_failed');
  const fixed = createIdGenerator({ clock: createManualClock(0), randomBytes: (length) => new Uint8Array(length).fill(255) });
  assert.equal(fixed.next(), `${'0'.repeat(10)}${'z'.repeat(16)}`);
  assert.match(createIdGenerator().next('turn'), /^turn_[0-9a-z]{26}$/);
  assert.throws(() => createIdGenerator({ randomBytes: () => new Uint8Array(3) }).next(), PlatformError);
});

test('clocks', () => {
  const clock = createManualClock(1000);
  clock.advance(500);
  assert.equal(clock.now(), 1500);
  clock.set(0);
  assert.equal(isoTimestamp(clock), '1970-01-01T00:00:00.000Z');
  assert.ok(Math.abs(systemClock.now() - Date.now()) < 1000);
});

test('residency: a restricting policy refuses other regions and untagged targets', () => {
  const policy: ResidencyPolicy = { restrict: true, home: 'region-a', allowed: ['region-b'] };
  assert.equal(isRegionAllowed(policy, 'region-a'), true);
  assert.equal(isRegionAllowed(policy, 'region-b'), true);
  assert.equal(isRegionAllowed(policy, 'region-c'), false);
  assert.equal(isRegionAllowed(policy, undefined), false);
  assert.equal(isRegionAllowed({ ...policy, restrict: false }, 'region-c'), true);
  assert.equal(parseRegionTag('region-a'), 'region-a');
  assertCode(() => parseRegionTag('Region A'), 'validation_failed');
});

test('autonomy levels are ordered, and the lowest ceiling wins', () => {
  assert.deepEqual(['L0', 'L1', 'L2', 'L3', 'L4'].map((level) => autonomyRank(level as 'L0')), [0, 1, 2, 3, 4]);
  assert.equal(autonomyAllows('L2', 'L2'), true);
  assert.equal(autonomyAllows('L2', 'L3'), false);
  assert.equal(autonomyAllows('L4', 'L0'), true);
  assert.equal(lowestAutonomy('L3', 'L1', 'L4'), 'L1');
  assert.equal(lowestAutonomy('L2'), 'L2');
  assertCode(() => autonomyRank('L9' as 'L0'), 'validation_failed');
});
