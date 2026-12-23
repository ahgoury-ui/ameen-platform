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
  autonomyCeiling,
  mayInvoke,
  type AutonomyLevel,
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
  assert.equal(autonomyCeiling('L3', 'L1', 'L4'), 'L1');
  assert.equal(autonomyCeiling('L2'), 'L2');
  assertCode(() => autonomyRank('L9' as 'L0'), 'validation_failed');
});

test('autonomy: tenant ceiling × agent ceiling × the action’s floor and ceiling', () => {
  const levels: AutonomyLevel[] = ['L0', 'L1', 'L2', 'L3', 'L4'];
  const rank = (level: AutonomyLevel): number => levels.indexOf(level);
  let allowed = 0;
  for (const strategy of levels) for (const tenant of levels) for (const agent of levels) for (const min of levels) for (const max of levels) {
    const expected = rank(strategy) <= rank(tenant) && rank(strategy) <= rank(agent) && rank(strategy) <= rank(max) && rank(strategy) >= rank(min);
    const actual = mayInvoke(strategy, { tenantCeiling: tenant, agentCeiling: agent, action: { minStrategyLevel: min, maxAutonomy: max } });
    assert.equal(actual, expected, `${strategy} under tenant ${tenant}, agent ${agent}, action ${min}..${max}`);
    if (actual) allowed += 1;
  }
  // For level s: s + 1 floors at or below it, and 5 - s choices for each of three ceilings at or above it.
  assert.equal(allowed, 1 * 125 + 2 * 64 + 3 * 27 + 4 * 8 + 5 * 1);
  const write = { minStrategyLevel: 'L3', maxAutonomy: 'L3' } as const;
  // A write that needs planned actions: not reachable from planned reads, nor under a lower ceiling, nor without confirmation at L4.
  assert.equal(mayInvoke('L2', { tenantCeiling: 'L4', agentCeiling: 'L4', action: write }), false);
  assert.equal(mayInvoke('L3', { tenantCeiling: 'L4', agentCeiling: 'L4', action: write }), true);
  assert.equal(mayInvoke('L3', { tenantCeiling: 'L2', agentCeiling: 'L4', action: write }), false);
  assert.equal(mayInvoke('L3', { tenantCeiling: 'L4', agentCeiling: 'L2', action: write }), false);
  assert.equal(mayInvoke('L4', { tenantCeiling: 'L4', agentCeiling: 'L4', action: write }), false);
  // A floor above its own ceiling can never run.
  for (const strategy of levels) assert.equal(mayInvoke(strategy, { tenantCeiling: 'L4', agentCeiling: 'L4', action: { minStrategyLevel: 'L3', maxAutonomy: 'L2' } }), false);
});

test('canonical JSON: arrays with holes, symbol keys and accessors are refused; edge values are deterministic', () => {
  const sparse = [1, 2, 3];
  delete sparse[1];
  const getter = Object.defineProperty({}, 'now', { enumerable: true, get: () => Date.now() });
  // eslint-disable-next-line no-sparse-arrays
  for (const bad of [new Array(1), [, 1], sparse, { nested: new Array(2) }, { [Symbol('s')]: 1 }, getter, Object.create({ inherited: 1 })]) {
    assertCode(() => canonicalJson(bad), 'validation_failed', inspect(bad));
  }
  assert.notEqual(canonicalJson([null]), canonicalJson([]));
  assert.equal(canonicalJson([-0, 0, 1.0, 1e-7, 123456789012345680000]), '[0,0,1,1e-7,123456789012345680000]');
  assert.equal(canonicalJson(Object.assign(Object.create(null), { b: 1, a: 2 })), '{"a":2,"b":1}');
  // Two spellings of one visible text are two keys; nothing is merged or dropped, and the order is fixed.
  const composed = '\u00e9';
  const decomposed = 'e\u0301';
  assert.equal(canonicalJson({ [decomposed]: 1, [composed]: 2 }), canonicalJson({ [composed]: 2, [decomposed]: 1 }));
  assert.equal(Object.keys(JSON.parse(canonicalJson({ [decomposed]: 1, [composed]: 2 })) as object).length, 2);
  assert.equal(canonicalJson('\ud800'), '"\\ud800"');
  assert.equal(canonicalJson({ ['__proto__']: 1 }), '{"__proto__":1}');
});
