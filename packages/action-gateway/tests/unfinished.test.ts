/** Writes nobody knows the end of, and actions that wait for a second person: what staff see, and what their answer does and does not do. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, sessionName, type ActionOutcome, type JsonObject, type Principal, type TelemetryPort, type TenantId, type TenantScope } from '@ameen/kernel';
import { DUAL_CONTROL_PERMISSION, SETTLE_PERMISSION, type SettleInput } from '../src/index.js';
import { UNFINISHED } from '../src/unfinished.js';
import { HOTEL, REFUND, SHOP, START, connected, iso, type Bench } from './fakes.js';

const ARGS = { orderId: 'o-1', total: '120.00' };
const NOTE = 'Seen in the order system: refund rf-1 of 14:02.';
const staff = (id: string, more: Partial<Principal> = {}): Principal => ({ kind: 'staff', id, tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: iso(START), ...more });
const SARA = staff('staff-sara');

/** A shop whose refunds policy allows without a question. */
async function open(): Promise<Bench> {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  made.identity.permissions.set('staff-sara', [SETTLE_PERMISSION, DUAL_CONTROL_PERMISSION]);
  made.identity.permissions.set('staff-desk', ['conversations.handle']);
  return made;
}
const refund = (made: Bench, idempotencyKey: string): Promise<ActionOutcome> => made.request({ actionId: REFUND.id, args: ARGS, idempotencyKey });
const inShop = <T>(made: Bench, run: (scope: TenantScope) => Promise<T>): Promise<T> => made.as(SHOP, run);
const unfinished = (made: Bench) => inShop(made, async (scope) => (await made.gateway.unfinished.list(scope)).items);
const settle = (made: Bench, id: string, input: Partial<SettleInput> = {}): Promise<ActionOutcome> => inShop(made, (scope) => made.gateway.unfinished.settle(scope, id, { principal: SARA, carriedOut: true, note: NOTE, ...input }));
const code = (run: Promise<unknown>): Promise<string> => run.then(() => 'done', (error: { code: string }) => error.code);

/** The process stops while the system works: nothing after the call is ever run. */
async function cutOff(made: Bench, key: string): Promise<void> {
  await new Promise<void>((reached) => {
    made.system.instead = () => {
      reached();
      return new Promise(() => undefined);
    };
    void refund(made, key).catch(() => undefined);
  });
  made.system.instead = undefined;
  assert.equal(made.system.posts(), 1);
}

test('a write that ended is on no list; one that was cut off is, once it can no longer be running', async () => {
  const made = await open();
  assert.equal((await refund(made, 'key-good')).status, 'executed');
  assert.deepEqual([(await unfinished(made)).length, (await inShop(made, (scope) => made.storage.kv.list(scope, UNFINISHED))).items.length], [0, 0]);
  made.system.calls.length = 0;
  await cutOff(made, 'key-cut');
  assert.deepEqual(await unfinished(made), [], 'it may still be running');
  const [entry] = (await inShop(made, (scope) => made.storage.kv.list(scope, UNFINISHED))).items;
  assert.ok(entry);
  assert.equal(await code(settle(made, entry.key)), 'conflict');
  made.clock.advance(3 * 60_000);
  const [found] = await unfinished(made);
  assert.deepEqual([found?.actionId, found?.reason, found?.sessionId, found?.execution['target']], [REFUND.id, 'interrupted', sessionName(cryptoRegistry, 'demo-shop', 'sess-1'), 'rest:orders/refundOrder']);
  assert.equal(JSON.stringify(found).includes('120.00'), false, 'the arguments are not kept with it');

  for (const [who, input] of [['a clerk', { principal: staff('staff-desk') }], ['a service', { principal: staff('staff-sara', { kind: 'service' }) }]] as const) assert.equal(await code(settle(made, entry.key, input)), 'forbidden', who);
  assert.equal(await code(settle(made, entry.key, { note: 'ok' })), 'validation_failed');
  assert.equal(await code(made.as(HOTEL, (scope) => made.gateway.unfinished.settle(scope, entry.key, { principal: { ...SARA, tenantId: HOTEL as TenantId }, carriedOut: true, note: NOTE }))), 'not_found');

  const outcome = await settle(made, entry.key);
  assert.equal(outcome.status, 'executed');
  assert.equal(made.system.posts(), 1, 'nothing was sent again');
  const recorded = made.ledger.entries.findLast(({ type }) => type === 'action.outcome.recorded');
  assert.deepEqual([recorded?.actor, (recorded?.data as JsonObject)['carriedOut'], (recorded?.data as JsonObject)['note']], [{ kind: 'staff', id: 'staff-sara' }, true, NOTE]);
  const receipt = made.ledger.receipts.at(-1) as unknown as JsonObject;
  assert.deepEqual([receipt['stage'], receipt['outcome'], receipt['idempotencyKey']], ['execution', 'executed', 'key-cut']);
  assert.deepEqual(await unfinished(made), []);
  // Whoever asks again under the key is given the recorded outcome, and the system hears nothing.
  assert.deepEqual(await refund(made, 'key-cut'), outcome);
  assert.equal(made.system.posts(), 1);
  assert.equal(await code(settle(made, entry.key)), 'not_found');
});

test('a write the system did not answer waits for staff, and "not carried out" settles it as failed', async () => {
  const made = await open();
  made.system.instead = () => {
    throw new Error('the connection broke');
  };
  const first = await refund(made, 'key-doubt');
  assert.equal(first.status === 'failed' && first.error.code, 'outcome_unknown');
  made.system.instead = undefined;
  const [found] = await unfinished(made);
  assert.equal(found?.reason, 'unknown');
  const outcome = await settle(made, found?.id ?? '', { carriedOut: false });
  assert.deepEqual([outcome.status, outcome.status === 'failed' && outcome.error.retryable], ['failed', false]);
  assert.deepEqual(await refund(made, 'key-doubt'), outcome);
  assert.equal(made.system.refunds.length, 0);
});

test('of two people who record at the same moment one is refused, and an interrupted recording is completed, not repeated', async () => {
  const made = await open();
  made.system.instead = () => {
    throw new Error('the connection broke');
  };
  await refund(made, 'key-1');
  await refund(made, 'key-2');
  const [one, two] = await unfinished(made);
  assert.ok(one && two);
  const both = await Promise.all([code(settle(made, one.id)), code(settle(made, one.id, { carriedOut: false }))]);
  assert.equal(both.filter((result) => result === 'done').length, 1, both.join());
  // The receipt cannot be written: what was recorded stays, and the next call carries it on.
  made.ledger.failingReceipt = () => true;
  assert.equal(await code(settle(made, two.id)), 'unavailable');
  made.ledger.failingReceipt = undefined;
  const records = made.ledger.entries.filter(({ type }) => type === 'action.outcome.recorded').length;
  assert.equal((await settle(made, two.id, { carriedOut: false })).status, 'executed', 'what was recorded first');
  assert.equal(made.ledger.entries.filter(({ type }) => type === 'action.outcome.recorded').length, records);
  assert.deepEqual(await unfinished(made), []);
});

test('staff see an action that needs a second person and answer it, with the permission for that and no other', async () => {
  const made = await open();
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { dualControl: true } });
  const list = () => inShop(made, async (scope) => (await made.gateway.held.list(scope)).items);
  const answer = (principal: Principal, id: string, accepted = true) => inShop(made, (scope) => made.gateway.held.answer(scope, id, { principal, accepted }));
  assert.equal((await refund(made, 'key-held')).status, 'confirmation_required');
  const [held] = await list();
  assert.deepEqual([held?.action.id, held?.args['total'], held?.customerId], [REFUND.id, '120.00', 'cust-7']);
  assert.deepEqual((await made.as(HOTEL, (scope) => made.gateway.held.list(scope))).items, []);
  const refused = await answer(staff('staff-desk'), held?.id ?? '');
  assert.equal(refused.status === 'failed' && refused.error.code, 'confirmation_invalid', 'handling conversations is not enough');
  assert.equal(made.system.posts(), 0);
  assert.equal((await answer(SARA, held?.id ?? '')).status, 'executed');
  assert.deepEqual([made.system.posts(), (await list()).length], [1, 0]);
  assert.equal((await answer(SARA, held?.id ?? '')).status, 'executed');
  assert.equal(made.system.posts(), 1, 'a second answer is given the first outcome');
  // One that waits for its customer is not on the list and cannot be answered here.
  made.policy.answer = () => 'confirm';
  await refund(made, 'key-customer');
  assert.deepEqual(await list(), []);
  const [pending] = (await inShop(made, (scope) => made.storage.kv.list(scope, 'actions.pending'))).items.filter(({ value }) => (value as JsonObject)['method'] === 'customer_confirmation');
  assert.equal(await code(answer(SARA, pending?.key ?? '')), 'not_found');
});

test('bindings and connectors that are in force are listed, and one that was tampered with stops the list', async () => {
  const made = await open();
  await inShop(made, async (scope) => {
    assert.deepEqual((await made.gateway.connectors.list(scope)).items.map(({ id, state }) => [id, state]), [['orders', 'approved']]);
    assert.deepEqual((await made.gateway.bindings.list(scope)).items.map(({ id }) => id).sort(), ['orders.lookup', 'orders.refund']);
    const [doc] = (await made.storage.documents.query(scope, 'actions.bindings')).items;
    assert.ok(doc);
    await made.storage.documents.put(scope, 'actions.bindings', doc.id, { ...doc.value, value: { ...(doc.value['value'] as JsonObject), version: '9' } });
    assert.equal(await code(made.gateway.bindings.list(scope)), 'integrity_failed');
  });
});

test('a write whose outcome is known and whose receipt cannot be written is shown as that, with the outcome, and is said in the log; staff cannot record another outcome over it, and it is not forgotten with its request', async () => {
  const logged: string[] = [];
  const telemetry = { log: (level: string, event: string, attributes: object) => void logged.push(`${level} ${event} ${JSON.stringify(attributes)}`) } as unknown as TelemetryPort;
  const made = await connected({ gateway: { telemetry } });
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  made.identity.permissions.set('staff-sara', [SETTLE_PERMISSION]);
  // The write ends, the system answered, and the receipt of it cannot be written; the process stops before it tidies up.
  made.ledger.failingReceipt = ({ stage }) => stage === 'execution';
  await refund(made, 'key-kept').catch(() => undefined);
  assert.equal((await inShop(made, (scope) => made.storage.kv.list(scope, UNFINISHED))).items.length, 1, 'its note is still there');
  made.system.calls.length = 0;
  await cutOff(made, 'key-cut');
  made.clock.advance(3 * 60_000);
  const attempts = made.ledger.attempts;
  const listed = await unfinished(made);
  assert.deepEqual(listed.map(({ reason, outcome }) => [reason, outcome]).sort(), [['interrupted', undefined], ['receipt_outstanding', 'executed']], 'both are shown, each as what it is');
  assert.ok(made.ledger.attempts > attempts, 'and the receipt was tried');
  assert.deepEqual(logged, ['warn actions.receipt.outstanding {"ameen.tenant.id":"demo-shop","error.type":"receipt_unwritable"}']);
  const kept = listed.find(({ reason }) => reason === 'receipt_outstanding')?.id ?? '';
  // Staff are told that nothing is to be recorded: "not carried out" would be the only receipt of a refund that was carried out.
  const refused = await settle(made, kept, { carriedOut: false }).then(() => undefined, (error: { code: string; details?: { reason?: string } }) => [error.code, error.details?.reason]);
  assert.deepEqual(refused, ['conflict', 'receipt_outstanding']);
  // The request is forgotten after its time. The outcome that was known is not: it is no write nobody knows the end of.
  made.clock.advance(8 * 86_400_000);
  const later = await unfinished(made);
  assert.deepEqual(later.map(({ reason, outcome }) => [reason, outcome]).sort(), [['interrupted', undefined], ['receipt_outstanding', 'executed']]);
  assert.deepEqual(await settle(made, kept, { carriedOut: false }).then(() => undefined, (error: { code: string }) => error.code), 'conflict');
  assert.ok(!made.ledger.receipts.some((receipt) => (receipt as unknown as JsonObject)['idempotencyKey'] === 'key-kept' && receipt.stage === 'execution'), 'no receipt of it yet, and none that says it failed');
  // When receipts can be written again, the next look completes it with the outcome it had, and its note goes.
  made.ledger.failingReceipt = undefined;
  assert.deepEqual((await unfinished(made)).map(({ reason }) => reason), ['interrupted']);
  assert.equal((await inShop(made, (scope) => made.storage.kv.list(scope, UNFINISHED))).items.length, 1);
  const written = made.ledger.receipts.filter((receipt) => (receipt as unknown as JsonObject)['idempotencyKey'] === 'key-kept' && receipt.stage === 'execution');
  assert.deepEqual(written.map(({ outcome }) => outcome), ['executed']);
});
