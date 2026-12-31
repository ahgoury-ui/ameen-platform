/** Closing a key: after it nothing is carried out under it, whoever still holds the request, and what was started is left alone. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome, ActionWithdrawal } from '@ameen/kernel';
import { HOTEL, REFUND, SHOP, connected, type Bench } from './fakes.js';

const ARGS = { orderId: 'o-1', total: '120.00' };
const KEY = 'run:r-1:3:1';
const AGENT = { kind: 'agent', id: 'agent-1', onBehalfOf: { kind: 'customer', id: 'cust-7' } } as const;

async function open(answer: 'allow' | 'confirm' = 'allow'): Promise<Bench> {
  const made = await connected();
  made.policy.answer = () => answer;
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  return made;
}
const refund = (made: Bench, idempotencyKey = KEY): Promise<ActionOutcome> => made.request({ actionId: REFUND.id, args: ARGS, idempotencyKey });
const withdraw = (made: Bench, tenantId: string = SHOP): Promise<ActionWithdrawal> =>
  made.as(tenantId, (scope) => made.gateway.withdraw(scope, { idempotencyKey: KEY, actionId: REFUND.id, args: ARGS, actor: AGENT, sessionId: 'sess-1', turnId: 'turn-1' }));
const errorOf = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : outcome.status);

test('a key nobody used is closed, a request that comes later carries out nothing, and a receipt says so', async () => {
  const made = await open();
  const closed = await withdraw(made);
  assert.equal(closed.state, 'withdrawn');
  const receipt = made.ledger.receipts.at(-1) as any;
  assert.deepEqual([receipt.stage, receipt.outcome, receipt.errorCode, receipt.idempotencyKey, receipt.requestedActionId], ['resolution', 'refused', 'conflict', KEY, REFUND.id]);
  assert.equal(errorOf(await refund(made)), 'conflict');
  assert.equal(made.system.posts(), 0);
  // Asked again, as a caller that was interrupted once more does: the same answer, and no second receipt of the closing.
  const receipts = made.ledger.receipts.length;
  assert.deepEqual(await withdraw(made), closed);
  assert.equal(made.ledger.receipts.length, receipts);
  // A new key is a new request.
  assert.equal((await refund(made, 'run:r-1:3:2')).status, 'executed');
  assert.equal(made.system.refunds.length, 1);
});

test('the key of another tenant is not touched', async () => {
  const made = await open();
  assert.equal((await withdraw(made, HOTEL)).state, 'withdrawn');
  assert.equal((await refund(made)).status, 'executed');
});

/** Withdraws at the exact point at which the gateway is about to make `call`, as another node would while this one is slow. */
async function during(made: Bench, where: string, state: string): Promise<{ readonly outcome: ActionOutcome; readonly closed: ActionWithdrawal }> {
  let closed: ActionWithdrawal | undefined;
  made.storage.intercept = async (call, place) => {
    if (call !== 'kv.set' || place !== where || closed !== undefined) return;
    if (made.storage.rows(SHOP, 'actions.requests').every(({ row }) => (row.value as { state: string }).state !== state)) return;
    made.storage.intercept = undefined;
    closed = await withdraw(made);
  };
  const outcome = await refund(made);
  assert.ok(closed, 'the point was reached');
  return { outcome, closed };
}

test('a request that was received and is still on its way is kept from starting', async () => {
  const made = await open();
  // The next write to the records of requests is the one to `executing`.
  const { outcome, closed } = await during(made, 'actions.requests', 'open');
  assert.equal(closed.state, 'withdrawn');
  assert.equal(errorOf(outcome), 'conflict');
  assert.equal(made.system.posts(), 0);
  assert.equal(made.storage.rows(SHOP, 'actions.unfinished').length, 0, 'no write is left behind as unfinished');
});

test('one that waits for a confirmation is withdrawn: its token does nothing, and what was asked is kept no longer', async () => {
  const made = await open('confirm');
  const asked = await refund(made);
  assert.ok(asked.status === 'confirmation_required');
  assert.equal(made.storage.rows(SHOP, 'actions.pending').length, 1);
  assert.equal((await withdraw(made)).state, 'withdrawn');
  assert.equal(made.storage.rows(SHOP, 'actions.pending').length, 0);
  assert.equal(errorOf(await made.confirm(asked.confirmation.token)), 'confirmation_invalid');
  assert.equal(made.system.posts(), 0);
});

test('a token that could not be removed finds the key closed', async () => {
  const made = await open('confirm');
  const asked = await refund(made);
  assert.ok(asked.status === 'confirmation_required');
  made.storage.failing = (call, where) => call === 'kv.delete' && where === 'actions.pending';
  assert.equal((await withdraw(made)).state, 'withdrawn');
  made.storage.failing = undefined;
  assert.equal(errorOf(await made.confirm(asked.confirmation.token)), 'conflict');
  assert.equal(made.system.posts(), 0);
});

test('what was carried out stays, and its outcome is given', async () => {
  const made = await open();
  const outcome = await refund(made);
  assert.deepEqual(await withdraw(made), { state: 'settled', outcome });
  assert.deepEqual(await refund(made), outcome);
  assert.equal(made.system.refunds.length, 1);
});

test('what was started and has no outcome is left alone', async () => {
  const made = await open();
  await new Promise<void>((reached) => {
    made.system.instead = () => {
      reached();
      return new Promise(() => undefined);
    };
    void refund(made).catch(() => undefined);
  });
  const [before] = made.storage.rows(SHOP, 'actions.requests');
  assert.deepEqual(await withdraw(made), { state: 'in_progress' });
  assert.deepEqual(made.storage.rows(SHOP, 'actions.requests')[0]?.row.value, before?.row.value);
  assert.equal(made.storage.rows(SHOP, 'actions.unfinished').length, 1, 'staff still find it');
});

test('a write the system did not answer is given as not known, never as withdrawn', async () => {
  const made = await open();
  made.system.instead = () => {
    throw new Error('the connection broke');
  };
  await refund(made);
  const found = await withdraw(made);
  assert.equal(found.state === 'settled' && errorOf(found.outcome), 'outcome_unknown');
});

test('while the store is away nothing is said to be withdrawn', async () => {
  const made = await open('confirm');
  await refund(made);
  made.storage.failing = (call, where) => call === 'kv.set' && where === 'actions.requests';
  await assert.rejects(withdraw(made), { code: 'unavailable' });
  made.storage.failing = undefined;
  assert.equal(await made.as(SHOP, async (scope) => (await made.gateway.lookup(scope, { idempotencyKey: KEY })).state), 'awaiting_confirmation');
});
