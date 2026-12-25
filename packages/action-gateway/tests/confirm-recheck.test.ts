/**
 * An answer to a confirmation arrives later than the request it answers. In between, the rules,
 * the tenant, the action and the customer's own standing can all have changed. The answer is held
 * to everything a new request would be held to at the moment it arrives, and to who may give it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionOutcome, ActorRef, JsonObject, Tenant } from '@ameen/kernel';
import { REFUND, SHOP, connected, tenant, tokenOf, type Bench } from './fakes.js';

const refund = { actionId: 'orders.refund', args: { orderId: 'o-1', total: '120.00' } } as const;
const stageOf = (made: Bench, outcome: ActionOutcome): string => {
  const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
  return `${String(receipt['stage'])}/${String(receipt['outcome'])}/${String(receipt['errorCode'])}`;
};
const asked = async (made: Bench): Promise<string> => tokenOf(await made.request(refund));

test('a decision that now asks for more than the customer was asked for stops the customer\'s yes', async () => {
  const made = await connected();
  // The rules are the same version; what they say for this request, at this hour, is not.
  const token = await asked(made);
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { dualControl: true } }) as never;
  assert.equal(stageOf(made, await made.confirm(token)), 'confirmation/refused/confirmation_invalid');
  assert.equal(made.system.posts(), 0, 'the customer alone did not carry out what now needs a second person');
  made.policy.answer = () => 'allow';
  assert.equal((await made.confirm(token)).status, 'failed', 'the token was used up: the request has to be made again, under the terms of now');
  assert.equal(made.system.posts(), 0);

  // A shorter time to answer that has already passed.
  const late = await asked(made);
  made.clock.advance(120_000);
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { expiresInMs: 60_000 } }) as never;
  assert.equal(stageOf(made, await made.confirm(late)), 'confirmation/refused/confirmation_invalid');
  assert.equal(made.system.posts(), 0);

  // The same terms, or lighter ones, change nothing.
  const inTime = await asked(made);
  made.clock.advance(30_000);
  assert.equal((await made.confirm(inTime)).status, 'executed');
  made.policy.answer = (_request, call) => (call % 2 === 1 ? ({ effect: 'confirm', confirmation: { dualControl: true } } as never) : 'allow');
  assert.equal(made.system.posts(), 1);
});

test('a ceiling that was lowered, or a tenant that was suspended, stops a confirmation as it stops a request', async () => {
  const made = await connected();
  const token = await asked(made);
  const changes: readonly (readonly [string, Partial<Tenant>])[] = [['the ceiling is below the action', { autonomyCeiling: 'L0' }], ['the tenant is suspended', { status: 'suspended' as Tenant['status'] }]];
  for (const [name, change] of changes) {
    made.tenants.set(SHOP, tenant(SHOP, 'live', change));
    assert.equal(stageOf(made, await made.confirm(token)), 'confirmation/refused/forbidden', name);
    assert.equal(((await made.request(refund)) as Extract<ActionOutcome, { status: 'failed' }>).error.code, 'forbidden', `${name}: a new request is refused the same way`);
  }
  assert.equal(made.system.posts(), 0);
  // Nothing was wrong with the pending action itself: with the tenant as it was, it can still be answered.
  made.tenants.set(SHOP, tenant(SHOP));
  assert.equal((await made.confirm(token)).status, 'executed');
});

test('a pending action that expires while the answer is being checked is not carried out', async () => {
  const made = await connected();
  const token = await asked(made);
  // The answer arrives in time; policy takes until after the end to decide.
  made.policy.answer = () => (made.clock.advance(700_000), 'allow');
  assert.equal(stageOf(made, await made.confirm(token)), 'confirmation/refused/confirmation_invalid');
  assert.equal(made.system.posts(), 0);
  const [kept] = made.storage.rows(SHOP, 'actions.pending');
  assert.equal((kept?.row.value as JsonObject)['state'], 'pending', 'the record does not say that a yes was accepted when none was');

  // The end passes while the token is being marked used: the last moment at which it can.
  const other = await connected();
  const second = await asked(other);
  other.clock.advance(599_000);
  const { kv } = other.storage;
  const set = kv.set;
  (kv as { set: typeof set }).set = async (scope, namespace, ...rest) => {
    if (namespace === 'actions.pending') other.clock.advance(2_000);
    return set(scope, namespace, ...rest);
  };
  assert.equal(stageOf(other, await other.confirm(second)), 'confirmation/refused/confirmation_invalid');
  assert.equal(other.system.posts(), 0);
});

test('the identity an action needs is needed again when it is confirmed', async () => {
  const made = await connected();
  const token = await asked(made);
  // The session is no longer signed in. The action has an argument that names whose data it touches.
  assert.equal(stageOf(made, await made.confirm(token, { customer: { id: 'cust-7', authLevel: 'anonymous' } })), 'confirmation/refused/unauthenticated');
  assert.equal(made.system.posts(), 0);
  assert.equal((await made.confirm(token)).status, 'executed', 'signed in again, the same answer counts');
});

test('an action whose arguments no longer fit it is not carried out on an old yes', async () => {
  const made = await connected();
  const token = await asked(made);
  // Same id, same version, a lower bound: someone changed the definition without saying so.
  made.packs.actions.set(REFUND.id, { ...REFUND, slots: REFUND.slots.map((slot) => (slot.name === 'total' ? { ...slot, maximum: 100 } : slot)) });
  assert.equal(stageOf(made, await made.confirm(token)), 'confirmation/refused/confirmation_invalid');
  made.packs.actions.set(REFUND.id, REFUND);
  assert.equal((await made.confirm(token)).status, 'failed', 'the token was used up');
  assert.equal(made.system.posts(), 0);
});

test('only the customer, in person, gives the customer\'s confirmation', async () => {
  const made = await connected();
  const token = await asked(made);
  const others: readonly ActorRef[] = [
    { kind: 'agent', id: 'orders-agent' },
    { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } },
    { kind: 'external_agent', id: 'agent-of-cust-7', onBehalfOf: { kind: 'customer', id: 'cust-7' } },
    { kind: 'staff', id: 'cust-7' },
    { kind: 'service', id: 'cust-7' },
    { kind: 'system', id: 'cust-7' },
    { kind: 'customer', id: 'cust-8' },
    { kind: 'customer', id: 'cust-7', onBehalfOf: { kind: 'customer', id: 'cust-8' } },
  ];
  for (const actor of others) {
    assert.equal(stageOf(made, await made.confirm(token, { actor })), 'confirmation/refused/confirmation_invalid', JSON.stringify(actor));
  }
  assert.equal(made.system.posts(), 0);
  const done = await made.confirm(token);
  assert.equal(done.status, 'executed', 'none of them used the token up');
  const proof = (made.ledger.receipt(done.receiptId) as unknown as JsonObject)['confirmation'] as JsonObject;
  assert.deepEqual([proof['method'], proof['confirmedBy']], ['customer_confirmation', { kind: 'customer', id: 'cust-7' }]);
});
