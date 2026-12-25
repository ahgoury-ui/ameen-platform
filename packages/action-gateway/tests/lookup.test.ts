/** What became of an idempotency key: asked without starting, changing or recording anything. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome } from '@ameen/kernel';
import { HOTEL, REFUND, SHOP, START, connected, iso, type Bench } from './fakes.js';

const REFUND_ARGS = { orderId: 'o-1', total: '120.00' };
const refund = (made: Bench, more: Parameters<Bench['request']>[0] = {}): Promise<ActionOutcome> => made.request({ actionId: 'orders.refund', args: REFUND_ARGS, ...more });

test('a lookup says what became of a key, starts nothing and writes nothing', async () => {
  const made = await connected();
  const look = (idempotencyKey: string, tenantId: string = SHOP) => made.as(tenantId, (scope) => made.gateway.lookup(scope, { idempotencyKey }));
  assert.deepEqual(await look('key-never'), { state: 'none' });

  // A read that ran: its outcome, as often as it is asked for.
  const read = await made.request({ idempotencyKey: 'key-read' });
  const [receipts, gets, decisions] = [made.ledger.receipts.length, made.system.gets(), made.policy.requests.length];
  assert.deepEqual(await look('key-read'), { state: 'settled', outcome: read });
  assert.deepEqual(await look('key-read'), { state: 'settled', outcome: read });

  // A write that waits for its yes: nothing was carried out, and the lookup hands out no token.
  const asked = await refund(made, { idempotencyKey: 'key-write' });
  assert.equal(asked.status, 'confirmation_required');
  assert.deepEqual(await look('key-write'), { state: 'awaiting_confirmation' });
  assert.equal(made.system.posts(), 0);

  // Confirmed: the outcome of the confirmation is found under the key of the request.
  const token = asked.status === 'confirmation_required' ? asked.confirmation.token : '';
  const done = await made.confirm(token);
  assert.equal(done.status, 'executed');
  assert.deepEqual(await look('key-write'), { state: 'settled', outcome: done });

  // Declined likewise.
  const second = await refund(made, { idempotencyKey: 'key-no' });
  const no = await made.confirm(second.status === 'confirmation_required' ? second.confirmation.token : '', { accepted: false });
  assert.deepEqual(await look('key-no'), { state: 'settled', outcome: no });

  // Looking changed nothing: no receipt, no decision, no call to the system beyond the ones above.
  const before = [made.ledger.receipts.length, made.system.gets(), made.system.posts(), made.policy.requests.length];
  for (const key of ['key-read', 'key-write', 'key-no', 'key-never', '']) await look(key);
  assert.deepEqual([made.ledger.receipts.length, made.system.gets(), made.system.posts(), made.policy.requests.length], before);
  assert.ok(receipts > 0 && gets > 0 && decisions > 0);
  // Another tenant finds nothing under the same key.
  assert.deepEqual(await look('key-read', HOTEL), { state: 'none' });
  // Kept as long as the request's record, and no longer.
  made.clock.advance(7 * 86_400_000 + 1);
  assert.deepEqual(await look('key-read'), { state: 'none' });
});

test('a lookup of a write whose executor never answered says that it is not known', async () => {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  await made.as(SHOP, async (scope) => {
    const { requestKey } = await import('../src/requests.js');
    const { cryptoRegistry } = await import('@ameen/kernel');
    const key = requestKey({ crypto: cryptoRegistry } as never, 'key-doubt');
    await made.storage.kv.set(scope, 'actions.requests', key, { requestId: 'req_x', fingerprint: 'f', state: 'executing', createdAt: iso(START) });
    assert.deepEqual(await made.gateway.lookup(scope, { idempotencyKey: 'key-doubt' }), { state: 'in_progress' });
    await made.storage.kv.set(scope, 'actions.requests', requestKey({ crypto: cryptoRegistry } as never, 'key-open'), { requestId: 'req_y', fingerprint: 'f', state: 'open', createdAt: iso(START) });
    assert.deepEqual(await made.gateway.lookup(scope, { idempotencyKey: 'key-open' }), { state: 'received' });
  });
});
