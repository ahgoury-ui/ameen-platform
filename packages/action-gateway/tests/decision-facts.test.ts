/** What policy was asked is handed over once for each request, under the name of its receipt, and never holds a request up. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DecidedRequest } from '@ameen/kernel';
import { REFUND, connected, tokenOf, type Bench } from './fakes.js';

async function watchedBench(): Promise<{ readonly made: Bench; readonly handed: DecidedRequest[] }> {
  const handed: DecidedRequest[] = [];
  const erasures = { stamp: async () => 'since-then', holds: async () => undefined };
  const made: Bench = await connected({ gateway: { erasures, facts: { keep: (_scope, decided) => void handed.push(decided) } } });
  return { made, handed };
}

test('every decision hands over what was asked, whatever came of it, with the stamp taken before it', async () => {
  const { made, handed } = await watchedBench();
  for (const effect of ['allow', 'deny', 'escalate', 'step_up'] as const) {
    made.policy.answer = () => effect;
    const outcome = await made.request({ args: { orderId: 'o-1' } });
    const last = handed.at(-1);
    assert.equal(last?.receiptId, outcome.receiptId, effect);
    const receipt = made.ledger.receipts.find(({ id }) => id === outcome.receiptId) as unknown as { readonly policy: { readonly decidedAt: string } };
    assert.equal(last?.request.at, receipt.policy.decidedAt, 'at the moment the receipt names');
    assert.deepEqual([last?.request.args, last?.request.customer, last?.request.action.id, last?.erasureStamp], [{ orderId: 'o-1', customerId: 'cust-7' }, { id: 'cust-7', authLevel: 'authenticated' }, 'orders.lookup', 'since-then']);
  }
  assert.equal(handed.length, 4);
});

test('a request that asks first is handed over once, and its yes is not another request', async () => {
  const { made, handed } = await watchedBench();
  const asked = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' } });
  assert.equal((await made.confirm(tokenOf(asked))).status, 'executed');
  assert.deepEqual(handed.map(({ receiptId }) => receiptId), [asked.receiptId]);
});

test('without a decision there is nothing to hand over, and a request sent again is the first one', async () => {
  const { made, handed } = await watchedBench();
  await made.request({ args: { unknown: 'x' } });
  made.policy.answer = () => {
    throw new Error('down');
  };
  await made.request();
  assert.equal(handed.length, 0);
  made.policy.answer = () => 'allow';
  await made.request({ idempotencyKey: 'again' });
  await made.request({ idempotencyKey: 'again' });
  assert.equal(handed.length, 1);
});
