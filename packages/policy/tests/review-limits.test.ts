/** Limits, after review round 1: every limit is evaluated, a damaged counter refuses, and a request is counted by who and what, not by an id alone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, PolicyDecision, PolicyRequest } from '@ameen/kernel';
import { VELOCITY_NAMESPACE, type Limit, type RuleSet } from '../src/index.js';
import { activateByApproval, activateFirst, fixture, rejectsWith, request, type Fixture } from './fakes.js';

const ALWAYS = { field: 'action.id', op: 'exists', value: true } as const;
const withLimits = (limits: readonly Limit[], version = 'v1'): RuleSet => ({ schema: 1, version, rules: [{ id: 'all', when: ALWAYS, effect: 'allow' }], limits });
const codes = (decision: PolicyDecision): string[] => decision.reasons.map((reason) => `${reason.ruleId}:${reason.code}`);
const velocity = (id: string, extra: Partial<Limit> = {}): Limit => ({ id, kind: 'velocity', actions: ['*'], per: 'customer', windowSeconds: 3600, maxCount: 1, ...extra } as Limit);
const decide = (f: Fixture, over: Partial<PolicyRequest> = {}): Promise<PolicyDecision> => f.engine.decide(f.shop, request(over, f.clock.now()));

/** The key of the one velocity counter a fixture has written. */
async function counterKey(f: Fixture): Promise<string> {
  let key = '';
  const set = f.storage.kv.set.bind(f.storage.kv);
  f.storage.kv.set = async (scope, namespace, name, value, options) => {
    if (namespace === VELOCITY_NAMESPACE) key = name;
    return set(scope, namespace, name, value, options);
  };
  await decide(f);
  f.storage.kv.set = set;
  return key;
}

test('of two limits that are passed, the denying one decides, in whatever order they are written', async () => {
  for (const order of [['esc', 'den'], ['den', 'esc']]) {
    const f = fixture();
    await activateFirst(f, withLimits(order.map((id) => velocity(id, id === 'esc' ? { effect: 'escalate' } : {}))));
    assert.equal((await decide(f)).effect, 'allow');
    const second = await decide(f);
    assert.deepEqual([second.effect, codes(second)], ['deny', ['den:limit_velocity_exceeded']], order.join());
  }
});

test('an escalating ceiling that is passed does not hide a velocity limit that cannot be evaluated', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([{ id: 'cap', kind: 'ceiling', actions: ['*'], max: '1', effect: 'escalate' }, velocity('den')]));
  const decision = await decide(f, { customer: { authLevel: 'anonymous' } });
  assert.deepEqual([decision.effect, codes(decision)], ['deny', ['den:limit_unevaluable']]);
  const known = await decide(f);
  assert.deepEqual([known.effect, codes(known)], ['escalate', ['cap:limit_ceiling_exceeded']], 'with nothing else wrong the ceiling escalates');
  assert.equal(f.storage.calls.filter((call) => call === 'kv.set').length, 1, 'a request a ceiling stops takes no place: only the first activation wrote');
});

test('a request that one limit stops takes no place in the limits after it either', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('tight'), velocity('wide', { maxCount: 2 })]));
  await decide(f);
  assert.equal((await decide(f)).effect, 'deny');
  assert.equal((await decide(f)).effect, 'deny');
  f.clock.advance(3_600_001);
  assert.equal((await decide(f)).effect, 'allow', 'the refused requests were not counted in the wide limit');
});

test('a counter that cannot be read refuses: it is never read as empty', async () => {
  const damage: JsonObject[] = [{ entries: 'garbage' }, { entries: [{ at: 'now', ref: 'x' }] }, { entries: [null] }, { entries: [{ at: 1, ref: 'x', amount: 'lots' }] }, { other: true }];
  for (const value of damage) {
    const f = fixture();
    await activateFirst(f, withLimits([velocity('v')]));
    const key = await counterKey(f);
    assert.equal((await decide(f)).effect, 'deny', 'the limit holds before the damage');
    await f.storage.kv.set(f.shop, VELOCITY_NAMESPACE, key, value);
    await rejectsWith(decide(f), 'unavailable', JSON.stringify(value));
  }
});

test('a total added to a limit later counts what was let through before', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('v', { maxCount: 100 })]));
  for (let n = 0; n < 3; n += 1) assert.equal((await decide(f, { args: { total: '1000', currency: 'AED' } })).effect, 'allow');
  await activateByApproval(f, withLimits([velocity('v', { maxCount: 100, maxTotal: '3500' })], 'v2'));
  assert.equal((await decide(f, { args: { total: '500', currency: 'AED' } })).effect, 'allow', '3000 were counted, 500 more fit');
  const over = await decide(f, { args: { total: { value: '1', currency: 'AED' } } });
  assert.deepEqual([over.effect, codes(over)], ['deny', ['v:limit_velocity_exceeded']]);
});

test('a total cannot be evaluated over earlier requests that had no quantity, or one in another unit: denied until they leave the period', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('v', { maxCount: 100 })]));
  assert.equal((await decide(f, { args: { orderId: 'o-1' } })).effect, 'allow');
  await activateByApproval(f, withLimits([velocity('v', { maxCount: 100, maxTotal: '1000', currency: 'AED' })], 'v2'));
  const blocked = await decide(f, { args: { total: { value: '1', currency: 'AED' } } });
  assert.deepEqual([blocked.effect, codes(blocked)], ['deny', ['v:limit_unevaluable']]);
  f.clock.advance(3_600_001);
  assert.equal((await decide(f, { args: { total: { value: '1', currency: 'AED' } } })).effect, 'allow');
  assert.equal((await decide(f, { args: { total: { value: '1', currency: 'USD' } } })).effect, 'deny', 'another unit than the limit counts in');
});

test('one request id is one request only for the same customer, session, actor, action and arguments', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('v', { per: 'tenant', maxCount: 2 })]));
  const same = { requestId: 'r-1' };
  assert.equal((await decide(f, same)).effect, 'allow');
  assert.equal((await decide(f, same)).effect, 'allow', 'decided again when its confirmation arrives: still one place');
  assert.equal((await decide(f, { ...same, customer: { id: 'cust-8', authLevel: 'authenticated' } })).effect, 'allow', 'another customer under the same id takes the second place');
  for (const other of [{ customer: { id: 'cust-9', authLevel: 'authenticated' as const } }, { sessionId: 'sess-2' }, { actor: { kind: 'agent' as const, id: 'other-agent' } }, { args: { total: '1' } }]) {
    assert.equal((await decide(f, { ...same, ...other })).effect, 'deny', `${JSON.stringify(other)} is another request and finds the limit full`);
  }
});

test('a quantity below zero cannot be counted by any limit, with a total or without, and never lowers a later total', async () => {
  const f = fixture();
  const ceiling: Limit = { id: 'c', kind: 'ceiling', actions: ['*'], max: '5000' } as Limit;
  await activateFirst(f, withLimits([ceiling, velocity('v', { maxCount: 100 })]));
  const negative = await decide(f, { args: { total: '-100000', currency: 'AED' } });
  assert.deepEqual([negative.effect, codes(negative).sort()], ['deny', ['c:limit_unevaluable', 'v:limit_unevaluable']]);
  await activateByApproval(f, withLimits([velocity('v', { maxCount: 100, maxTotal: '1000' })], 'v2'));
  assert.equal((await decide(f, { args: { total: '900' } })).effect, 'allow');
  const second = await decide(f, { args: { total: '900.01' } });
  assert.deepEqual([second.effect, codes(second)], ['deny', ['v:limit_velocity_exceeded']], 'the negative request left nothing behind to make room');
});

test('an entry below zero that is in a counter all the same makes its total unevaluable', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('v', { maxCount: 100, maxTotal: '1000' })]));
  const key = await counterKey(f);
  await f.storage.kv.set(f.shop, VELOCITY_NAMESPACE, key, { entries: [{ at: f.clock.now(), ref: 'earlier', amount: '-100000' }] });
  const blocked = await decide(f, { args: { total: '900' } });
  assert.deepEqual([blocked.effect, codes(blocked)], ['deny', ['v:limit_unevaluable']]);
});

test('a total in one unit is not evaluated over counted requests in another', async () => {
  const f = fixture();
  await activateFirst(f, withLimits([velocity('v', { maxCount: 100 })]));
  assert.equal((await decide(f, { args: { total: { value: '5', currency: 'USD' } } })).effect, 'allow');
  await activateByApproval(f, withLimits([velocity('v', { maxCount: 100, maxTotal: '1000', currency: 'AED' })], 'v2'));
  const blocked = await decide(f, { args: { total: { value: '1', currency: 'AED' } } });
  assert.deepEqual([blocked.effect, codes(blocked)], ['deny', ['v:limit_unevaluable']], 'the 5 USD counted before cannot be added to a total in AED');
  f.clock.advance(3_600_001);
  assert.equal((await decide(f, { args: { total: { value: '1', currency: 'AED' } } })).effect, 'allow');
});
