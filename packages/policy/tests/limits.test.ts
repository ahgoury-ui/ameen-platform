/** Built-in limits: ceilings and velocity, also under concurrent requests and with a failing store. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PolicyDecision, PolicyRequest } from '@ameen/kernel';
import { VELOCITY_NAMESPACE, type Limit, type RuleSet } from '../src/index.js';
import { HOUR, MINUTE, action, activateFirst, fixture, rejectsWith, request, type Fixture } from './fakes.js';

const ALWAYS = { field: 'action.id', op: 'exists', value: true } as const;
const withLimits = (limits: readonly Limit[], effect: 'allow' | 'confirm' | 'deny' = 'allow'): RuleSet => ({ schema: 1, version: 'v1', rules: [{ id: 'all', when: ALWAYS, effect }], limits });
const codes = (decision: PolicyDecision): string[] => decision.reasons.map((reason) => `${reason.ruleId}:${reason.code}`);
const ceiling = (extra: Partial<Limit> = {}): Limit => ({ id: 'cap', kind: 'ceiling', actions: ['orders.refund'], max: '500.00', ...extra } as Limit);
const velocity = (extra: Partial<Limit> = {}): Limit => ({ id: 'rate', kind: 'velocity', actions: ['orders.*'], per: 'customer', windowSeconds: 3600, maxCount: 3, ...extra } as Limit);

async function decideAt(f: Fixture, over: Partial<PolicyRequest> = {}): Promise<PolicyDecision> {
  return f.engine.decide(f.shop, request(over, f.clock.now()));
}

test('a ceiling lets a request at the limit through and stops one above it', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([ceiling()]));
  assert.equal((await decideAt(f, { args: { total: '500.00' } })).effect, 'allow');
  assert.equal((await decideAt(f, { args: { total: 500 } })).effect, 'allow');
  const over = await decideAt(f, { args: { total: '500.01' } });
  assert.deepEqual([over.effect, codes(over)], ['deny', ['cap:limit_ceiling_exceeded']]);
  assert.equal((await decideAt(f, { args: { total: '900719925474099300000.01' } })).effect, 'deny', 'beyond what a float can tell apart');
});

test('a ceiling that cannot be measured denies', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([ceiling({ currency: 'AED' })]));
  const cases: [string, PolicyRequest['args']][] = [
    ['no amount', { orderId: 'o-1' }],
    ['a word', { total: 'lots', currency: 'AED' }],
    ['a negative amount', { total: '-5', currency: 'AED' }],
    ['an inexact number', { total: 0.1 + 0.2, currency: 'AED' }],
    ['no currency', { total: '10' }],
    ['another currency', { total: { value: '10', currency: 'USD' } }],
  ];
  for (const [name, args] of cases) {
    const decision = await decideAt(f, { args });
    assert.deepEqual([decision.effect, codes(decision)], ['deny', ['cap:limit_unevaluable']], name);
  }
  assert.equal((await decideAt(f, { args: { total: { value: '10', currency: 'AED' } } })).effect, 'allow');
});

test('a ceiling covers the actions it names and may escalate instead of denying', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([ceiling({ effect: 'escalate' }), ceiling({ id: 'all-cap', actions: ['*'], max: '10000' })]));
  const over = await decideAt(f, { args: { total: '600' } });
  assert.deepEqual([over.effect, codes(over)], ['escalate', ['cap:limit_ceiling_exceeded']]);
  const other = await decideAt(f, { action: action({ id: 'orders.cancel' }), args: { total: '600' } });
  assert.equal(other.effect, 'allow', 'the named ceiling is for another action');
  const both = await decideAt(f, { args: { total: '20000' } });
  assert.deepEqual([both.effect, codes(both)], ['deny', ['all-cap:limit_ceiling_exceeded']], 'deny is the more restrictive of the two');
});

test('limits never loosen what the rules decided, and are not consulted for a request the rules stop', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([ceiling(), velocity()], 'deny'));
  const before = f.storage.calls.length;
  const decision = await decideAt(f, { args: { total: '99999' } });
  assert.deepEqual(codes(decision), ['all:rule_matched']);
  assert.ok(!f.storage.calls.slice(before).includes('kv.set'), 'a denied request takes no place in a velocity limit');
});

test('a confirm decision is also held to the limits', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([ceiling()], 'confirm'));
  assert.equal((await decideAt(f, { args: { total: '10' } })).effect, 'confirm');
  assert.equal((await decideAt(f, { args: { total: '501' } })).effect, 'deny');
});

test('velocity: so many requests per customer in a moving period', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity()]));
  for (let n = 0; n < 3; n += 1) {
    assert.equal((await decideAt(f)).effect, 'allow', `request ${n + 1}`);
    f.clock.advance(10 * MINUTE);
  }
  const fourth = await decideAt(f);
  assert.deepEqual([fourth.effect, codes(fourth)], ['deny', ['rate:limit_velocity_exceeded']]);
  assert.equal((await decideAt(f, { customer: { id: 'cust-8', authLevel: 'authenticated' } })).effect, 'allow', 'another customer has their own count');
  // The first request was 30 minutes ago. 31 minutes on, it has left the period; the other two have not.
  f.clock.advance(31 * MINUTE);
  assert.equal((await decideAt(f)).effect, 'allow');
  assert.equal((await decideAt(f)).effect, 'deny');
});

test('velocity: a refused request does not use up a place', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 1 } as Partial<Limit>)]));
  assert.equal((await decideAt(f)).effect, 'allow');
  for (let n = 0; n < 5; n += 1) assert.equal((await decideAt(f)).effect, 'deny');
  f.clock.advance(HOUR + 1);
  assert.equal((await decideAt(f)).effect, 'allow', 'the refusals did not extend the period');
});

test('velocity: the total in the period, exactly', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 100, maxTotal: '0.30' } as Partial<Limit>)]));
  assert.equal((await decideAt(f, { args: { total: '0.10' } })).effect, 'allow');
  assert.equal((await decideAt(f, { args: { total: '0.20' } })).effect, 'allow', '0.1 + 0.2 is exactly 0.3 here');
  const over = await decideAt(f, { args: { total: '0.01' } });
  assert.deepEqual([over.effect, codes(over)], ['deny', ['rate:limit_velocity_exceeded']]);
  const unknown = await decideAt(f, { args: {} });
  assert.deepEqual(codes(unknown), ['rate:limit_unevaluable'], 'a total needs an amount');
});

test('velocity per customer cannot be measured for a customer who is not identified', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity()]));
  const decision = await decideAt(f, { customer: { authLevel: 'anonymous' } });
  assert.deepEqual([decision.effect, codes(decision)], ['deny', ['rate:limit_unevaluable']]);
});

test('velocity per session and per tenant', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ id: 'per-session', per: 'session', maxCount: 1 } as Partial<Limit>), velocity({ id: 'per-tenant', per: 'tenant', maxCount: 3 } as Partial<Limit>)]));
  assert.equal((await decideAt(f)).effect, 'allow');
  assert.deepEqual(codes(await decideAt(f)), ['per-session:limit_velocity_exceeded']);
  assert.equal((await decideAt(f, { sessionId: 'sess-2', customer: { id: 'cust-8', authLevel: 'authenticated' } })).effect, 'allow');
  assert.equal((await decideAt(f, { sessionId: 'sess-3' })).effect, 'allow');
  assert.deepEqual(codes(await decideAt(f, { sessionId: 'sess-4' })), ['per-tenant:limit_velocity_exceeded']);
});

test('velocity: when one limit stops a request, the place taken in another is given back', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ id: 'wide', maxCount: 2 } as Partial<Limit>), velocity({ id: 'narrow', per: 'session', maxCount: 1 } as Partial<Limit>)]));
  assert.equal((await decideAt(f)).effect, 'allow');
  for (let n = 0; n < 4; n += 1) assert.deepEqual(codes(await decideAt(f)), ['narrow:limit_velocity_exceeded']);
  assert.equal((await decideAt(f, { sessionId: 'sess-2' })).effect, 'allow', 'the wide limit still has its second place');
  assert.deepEqual(codes(await decideAt(f, { sessionId: 'sess-3' })), ['wide:limit_velocity_exceeded']);
});

test('velocity: one request decided twice under one requestId is counted once', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 2 } as Partial<Limit>)], 'confirm'));
  // Proposed, then decided again when the confirmation arrives.
  assert.equal((await decideAt(f, { requestId: 'req-1' })).effect, 'confirm');
  assert.equal((await decideAt(f, { requestId: 'req-1' })).effect, 'confirm');
  assert.equal((await decideAt(f, { requestId: 'req-2' })).effect, 'confirm');
  assert.equal((await decideAt(f, { requestId: 'req-2' })).effect, 'confirm', 'still the same second request');
  assert.equal((await decideAt(f, { requestId: 'req-3' })).effect, 'deny');
  // The id does not cover other arguments: that is another request.
  f.clock.advance(HOUR + 1);
  assert.equal((await decideAt(f, { requestId: 'req-9', args: { total: '1' } })).effect, 'confirm');
  assert.equal((await decideAt(f, { requestId: 'req-9', args: { total: '2' } })).effect, 'confirm');
  assert.equal((await decideAt(f, { requestId: 'req-9', args: { total: '3' } })).effect, 'deny');
});

test('velocity: without a requestId every decision counts', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 2 } as Partial<Limit>)]));
  assert.deepEqual([(await decideAt(f)).effect, (await decideAt(f)).effect, (await decideAt(f)).effect], ['allow', 'allow', 'deny']);
});

test('velocity: of many requests at once, on two nodes, exactly as many pass as the limit allows', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 5 } as Partial<Limit>)]));
  const second = fixture({ storage: f.storage, clock: f.clock, ledger: f.ledger });
  const decisions = await Promise.all(Array.from({ length: 12 }, (_, n) => (n % 2 === 0 ? f : second).engine.decide(f.shop, request({ sessionId: `sess-${n}` }))));
  assert.equal(decisions.filter((decision) => decision.effect === 'allow').length, 5);
  assert.equal(decisions.filter((decision) => decision.effect === 'deny').length, 7);
});

test('velocity: when the counter cannot be read or written the request is refused, not let through', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity()]));
  await decideAt(f);
  let pointerReads = 0;
  // The pointer to the rule set is read first; every read after it is the counter.
  f.storage.failing = (call) => call === 'kv.get' && (pointerReads += 1) > 1;
  await rejectsWith(decideAt(f), 'unavailable', 'read');
  f.storage.failing = (call) => call === 'kv.set';
  await rejectsWith(decideAt(f), 'unavailable', 'write');
  f.storage.failing = undefined;
  assert.equal((await decideAt(f)).effect, 'allow', 'the failed attempts were not counted');
  assert.equal((await decideAt(f)).effect, 'allow');
  assert.equal((await decideAt(f)).effect, 'deny');
});

test('velocity: a counter that keeps changing under the request ends in a refusal', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity({ maxCount: 1000 } as Partial<Limit>)]));
  let n = 0;
  // Another writer gets in before every write of this request.
  const original = f.storage.kv.set.bind(f.storage.kv);
  (f.storage.kv as { set: typeof original }).set = async (scope, namespace, key, value, options) => {
    if (namespace === VELOCITY_NAMESPACE && options?.ifVersion !== undefined) await original(scope, namespace, key, { entries: [{ at: f.clock.now(), ref: `other-${(n += 1)}` }] }, { ttlMs: HOUR });
    return original(scope, namespace, key, value, options);
  };
  await rejectsWith(decideAt(f), 'unavailable');
  assert.ok(n >= 32, 'it tried a bounded number of times');
});

test('velocity keeps no customer id in the key of its counter', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity()]));
  const keys: string[] = [];
  const original = f.storage.kv.set.bind(f.storage.kv);
  (f.storage.kv as { set: typeof original }).set = async (scope, namespace, key, value, options) => {
    keys.push(`${namespace}/${key}`);
    return original(scope, namespace, key, value, options);
  };
  await decideAt(f);
  assert.equal(keys.length, 1);
  assert.match(keys[0] as string, /^policy\.velocity\/rate\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!(keys[0] as string).includes('cust-7'));
});
