/** What a change says of its effect before anybody made one, and what an approval decides then: the view looks a short way, the approval all the way. Decision 0121. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope, type JsonObject, type Principal } from '@ameen/kernel';
import { createEffects, type EffectsDeps } from '../src/effects/index.js';
import { MOST_RECORDS } from '../src/effects/history.js';

const SHOP = tenantScope('demo-shop');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const WHO = { id: 'demo-admin', kind: 'staff', tenantId: 'demo-shop' } as unknown as Principal;
const RULES: JsonObject = { schema: 1, version: 'next', rules: [] };

/** A tenant with so many records, one of them a decision if its sequence is given. `pageMs`: how long the store takes for a page, `endMs`: to say where the ledger ends. */
function tenant(t: TestContext, records: number, { decision, pageMs = 0, endMs = 0 }: { readonly decision?: number; readonly pageMs?: number; readonly endMs?: number } = {}) {
  let passed = 0;
  t.mock.method(performance, 'now', () => passed);
  const [written, read] = [[] as string[], { count: 0 }];
  const record = (sequence: number): object => ({
    sequence, recordedAt: new Date(NOW - (records - sequence) * 10).toISOString(), kind: sequence === decision ? 'receipt' : 'entry',
    body: sequence === decision ? { id: 'rcp_1', action: { id: 'orders.x' }, policy: { decidedAt: new Date(NOW - 1000).toISOString() } } : { type: 'turn' },
  });
  const effects = createEffects({
    storage: { kv: { get: async () => undefined } }, clock: { now: () => NOW }, crypto: cryptoRegistry, facts: {},
    policy: { ruleSets: { active: async () => ({ version: 'now', digest: 'sha-256:other' }) } },
    trust: { ledger: {
      read: async (_scope: unknown, { afterSequence = 0, limit = 100 } = {}) => {
        passed += limit > 1 ? pageMs : endMs;
        const found = Array.from({ length: Math.max(0, Math.min(limit, records - afterSequence)) }, (_, index) => record(afterSequence + index + 1));
        read.count += found.length;
        return { records: found, bounds: { last: records, firstRetained: 1 } };
      },
      append: async (_scope: unknown, { type }: { readonly type: string }) => void written.push(type),
    } },
  } as unknown as EffectsDeps);
  return {
    written, read,
    view: async () => (await effects.of(SHOP, { status: 'pending' }, RULES))?.state,
    approve: () => effects.check(SHOP, WHO, { version: 'next', digest: 'sha-256:next' }).then(() => 'allowed', (error: { readonly details?: { readonly reason?: string } }) => error.details?.reason),
  };
}

test('a long ledger without a decision: the view says that it is not known yet, reads little, and the approval finds out', async (t) => {
  const { view, approve, written, read } = tenant(t, 20_000);
  assert.equal(await view(), 'not_known');
  assert.ok(read.count <= 5001, String(read.count));
  assert.equal(await approve(), 'allowed');
  assert.deepEqual(written, ['policy.effect.no_history']);
});

test('a short ledger without a decision is seen whole, by both', async (t) => {
  const { view, approve } = tenant(t, 4000);
  assert.deepEqual([await view(), await approve()], ['no_history', 'allowed']);
});

test('a decision further back than the view looks is found by the approval', async (t) => {
  const { view, approve, written } = tenant(t, 20_000, { decision: 100 });
  assert.deepEqual([await view(), await approve(), written], ['not_known', 'effect_missing', []]);
  assert.equal(await tenant(t, 20_000, { decision: 19_000 }).view(), 'missing', 'a near one is found by the view');
});

test('a slow store changes what the view knows, and not what is approved, as long as the approval comes to the end', async (t) => {
  const slow = tenant(t, 4000, { pageMs: 600 });
  assert.deepEqual([await slow.view(), await slow.approve()], ['not_known', 'allowed']);
  const slower = tenant(t, 4000, { pageMs: 3000 });
  assert.deepEqual([await slower.view(), await slower.approve(), slower.written], ['not_known', 'effect_missing', []], 'where the end was not seen there may have been one');
  assert.equal(await tenant(t, MOST_RECORDS + 2000).approve(), 'effect_missing');
});

test('the newest records are looked at however slow the store is, so a tenant with few of them always gets an answer', async (t) => {
  assert.equal(await tenant(t, 500, { endMs: 20_000, decision: 400 }).view(), 'missing');
  const none = tenant(t, 500, { endMs: 20_000 });
  assert.deepEqual([await none.view(), await none.approve()], ['no_history', 'allowed']);
  assert.equal(await tenant(t, 4000, { endMs: 20_000 }).view(), 'not_known', 'the rest is not waited for');
});
