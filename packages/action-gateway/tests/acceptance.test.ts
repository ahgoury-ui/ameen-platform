/**
 * The acceptance items of work package 06, against a mock REST system behind the gateway's
 * transport: read, confirmed write, duplicate confirm executes once, wrong-session confirm refused,
 * live tenant without binding refuses, private-range URL refused, masked fields never leave the
 * gateway. The same items run against a real listener in real-listener.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, cryptoRegistry, sessionName, type ActionOutcome, type JsonObject, type JsonValue } from '@ameen/kernel';
import { CARD, CONNECTOR, EMAIL, HOTEL, LOOKUP, LOOKUP_BINDING, NATIONAL_ID, REFUND_BINDING, SHOP, bench, connected, everythingKept, reply, tenant, tokenOf, type Bench } from './fakes.js';

const REFUND_ARGS = { orderId: 'o-1', total: '120.00' };
const refund = (made: Bench, more: Parameters<Bench['request']>[0] = {}): Promise<ActionOutcome> => made.request({ actionId: 'orders.refund', args: REFUND_ARGS, ...more });
const failedWith = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);

test('a read goes through the connector to the system and comes back mapped and masked', async () => {
  const made = await connected();
  const outcome = await made.request({ args: { orderId: 'o-1' } });

  assert.equal(outcome.status, 'executed');
  const [call] = made.system.calls;
  assert.equal(made.system.calls.length, 1);
  // The argument mapping decided where each value went; the customer's id came from the gateway.
  assert.deepEqual([call?.method, call?.path, call?.host], ['GET', '/api/orders/o-1?customer=cust-7', 'orders.demo-shop.example']);
  assert.equal(call?.address, '93.184.216.34', 'the request went to the address that was checked');
  assert.equal(call?.headers['authorization'], 'Bearer orders-system-credential-1');
  assert.equal(call?.headers['idempotency-key'], undefined, 'a read carries no idempotency key');
  const result = (outcome as { result: JsonObject }).result;
  assert.deepEqual([result['id'], result['status'], result['total']], ['o-1', 'paid', '120.00']);

  const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
  assert.deepEqual(made.ledger.kinds(), ['execution/executed']);
  assert.deepEqual(receipt['action'], { id: 'orders.lookup', version: '1', access: 'read', riskTier: 'low' });
  assert.deepEqual(receipt['execution'], { kind: 'connector', target: 'rest:orders/getOrder', bindingSource: 'tenant', bindingVersion: '1', region: 'local', startedAt: '2026-12-24T08:00:00.000Z', finishedAt: '2026-12-24T08:00:00.000Z' });
  assert.equal((receipt['policy'] as JsonObject)['effect'], 'allow');
  assert.equal(receipt['requestedActionId'], 'orders.lookup');
  assert.deepEqual(receipt['argumentHash'], cryptoRegistry.hash('sha-256', canonicalJson({ orderId: 'o-1' })), 'the digest is of the arguments as received');
  assert.equal(JSON.stringify(receipt).includes('o-1'), false, 'the arguments themselves are not in the receipt');
});

test('a write of high risk runs only after the customer confirms, and is recorded before it is started', async () => {
  const made = await connected();
  const asked = await refund(made);

  assert.equal(asked.status, 'confirmation_required');
  assert.equal(made.system.calls.length, 0, 'nothing is sent before the answer');
  assert.deepEqual(made.ledger.kinds(), ['policy/awaiting_confirmation']);
  const awaiting = made.ledger.receipt(asked.receiptId) as unknown as JsonObject;
  assert.equal((awaiting['policy'] as JsonObject)['effect'], 'confirm');
  assert.deepEqual(((awaiting['policy'] as JsonObject)['reasons'] as JsonObject[]).map((reason) => reason['code']), ['rule', 'high_risk_write']);
  const token = tokenOf(asked);
  assert.deepEqual(awaiting['tokenHash'], cryptoRegistry.hash('sha-256', token));
  assert.equal(made.storage.dump().includes(token), false, 'the token is stored nowhere');
  assert.equal(JSON.stringify(made.ledger.receipts).includes(token), false);

  const done = await made.confirm(token);
  assert.equal(done.status, 'executed');
  assert.deepEqual((done as { result: JsonValue }).result, { refundId: 'rf-1', refunded: '120.00' });
  assert.equal(made.system.posts(), 1);
  const [call] = made.system.calls;
  assert.deepEqual([call?.method, call?.path], ['POST', '/api/orders/o-1/refunds']);
  assert.deepEqual(call?.body, { total: '120.00', reason: 'refund of o-1 for cust-7' });
  assert.match(call?.headers['idempotency-key'] ?? '', /^ameen-[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(made.system.refunds.map((item) => [item.orderId, item.total]), [['o-1', '120.00']]);

  const receipt = made.ledger.receipt(done.receiptId) as unknown as JsonObject;
  assert.deepEqual(made.ledger.kinds(), ['policy/awaiting_confirmation', 'execution/executed']);
  assert.equal(receipt['continues'], asked.receiptId);
  assert.deepEqual(receipt['confirmation'], { method: 'customer_confirmation', tokenHash: cryptoRegistry.hash('sha-256', token), confirmedBy: { kind: 'customer', id: 'cust-7' }, confirmedAt: '2026-12-24T08:00:00.000Z' });
  assert.equal((receipt['policy'] as JsonObject)['effect'], 'confirm');
  // Record, then act: the ledger said the write was about to start before the system heard of it.
  const started = made.timeline.indexOf('entry:action.execution.started');
  assert.ok(started >= 0 && started < made.timeline.indexOf('system:POST /api/orders/o-1/refunds'), made.timeline.join(' | '));
});

test('a write is not started when the ledger cannot record that it is about to be', async () => {
  const made = await connected();
  const token = tokenOf(await refund(made));
  made.ledger.failingEntry = (type) => type === 'action.execution.started';

  const outcome = await made.confirm(token);
  assert.equal(failedWith(outcome), 'unavailable');
  assert.equal(made.system.calls.length, 0);
  assert.equal(made.ledger.kinds().at(-1), 'binding/refused');
});

test('a confirmation that is answered twice executes once', async () => {
  const made = await connected();
  const token = tokenOf(await refund(made));

  const first = await made.confirm(token);
  const second = await made.confirm(token, { turnId: 'turn-3' });
  assert.equal(first.status, 'executed');
  assert.deepEqual(second, first, 'the second answer is told what the first one did');
  assert.equal(made.system.posts(), 1);
  assert.equal(made.system.refunds.length, 1);
  assert.deepEqual(made.ledger.kinds(), ['policy/awaiting_confirmation', 'execution/executed']);
});

test('two answers at the same moment execute once', async () => {
  const made = await connected();
  const token = tokenOf(await refund(made));

  const outcomes = await Promise.all([made.confirm(token), made.confirm(token, { turnId: 'turn-3' }), made.confirm(token, { turnId: 'turn-4' })]);
  assert.equal(made.system.posts(), 1, 'the system was called once');
  assert.equal(outcomes.filter((outcome) => outcome.status === 'executed').length, 1);
  // The others were told that the request is taken; none of them ran anything.
  assert.deepEqual(outcomes.filter((outcome) => outcome.status !== 'executed').map(failedWith), ['conflict', 'conflict']);
  assert.equal(made.ledger.entries.filter((entry) => entry.type === 'action.execution.started').length, 1);
});

test('a confirmation from another session, another customer or another tenant is refused and uses nothing up', async () => {
  const made = await connected();
  const asked = await refund(made);
  const token = tokenOf(asked);

  const wrongSession = await made.confirm(token, { sessionId: 'sess-2' });
  assert.equal(failedWith(wrongSession), 'confirmation_invalid');
  const refusal = made.ledger.receipt(wrongSession.receiptId) as unknown as JsonObject;
  assert.deepEqual([refusal['stage'], refusal['outcome'], refusal['sessionId'], refusal['continues']], ['confirmation', 'refused', sessionName(cryptoRegistry, 'demo-shop', 'sess-2'), asked.receiptId]);

  const wrongCustomer = await made.confirm(token, { customer: { id: 'cust-8', authLevel: 'authenticated' }, actor: { kind: 'customer', id: 'cust-8' } });
  assert.equal(failedWith(wrongCustomer), 'confirmation_invalid');

  // In another tenant the token matches nothing at all: the receipt names no action.
  const otherTenant = await made.confirm(token, {}, HOTEL);
  assert.equal(failedWith(otherTenant), 'confirmation_invalid');
  const unknown = made.ledger.receipt(otherTenant.receiptId) as unknown as JsonObject;
  assert.deepEqual([unknown['stage'], unknown['tenantId'], unknown['action'], unknown['requestedActionId']], ['token', HOTEL, undefined, undefined]);

  assert.equal(made.system.calls.length, 0, 'none of them reached the system');
  // The customer it was for, in the session it was asked in, can still answer.
  assert.equal((await made.confirm(token)).status, 'executed');
  assert.equal(made.system.posts(), 1);
});

test('a live tenant without a binding is refused; demonstration data answers only for a demo tenant', async () => {
  const fixtures = { get: async () => ({ id: 'o-1', status: 'demo', customer: { card: CARD } }) };
  const made = bench({ gateway: { fixtures } });

  const live = await made.request();
  assert.equal(failedWith(live), 'binding_missing');
  const receipt = made.ledger.receipt(live.receiptId) as unknown as JsonObject;
  assert.deepEqual([receipt['stage'], receipt['outcome'], receipt['errorCode']], ['binding', 'refused', 'binding_missing']);
  assert.equal(receipt['execution'], undefined, 'nothing was executed, so the receipt names no execution');
  assert.equal(made.system.calls.length, 0);

  // A pack that offers demonstration data as its default does not change that.
  made.packs.defaults.set(LOOKUP.id, { ...LOOKUP_BINDING, source: 'fixture', target: { kind: 'fixture', ref: 'orders.lookup' }, argumentMapping: [] });
  assert.equal(failedWith(await made.request()), 'binding_missing');

  made.tenants.set(SHOP, tenant(SHOP, 'demo'));
  const demo = await made.request();
  assert.equal(demo.status, 'executed');
  assert.deepEqual((demo as { result: JsonValue }).result, { id: 'o-1', status: 'demo', customer: { card: '****1111' } });
  assert.equal(((made.ledger.receipt(demo.receiptId) as unknown as JsonObject)['execution'] as JsonObject)['bindingSource'], 'fixture');
});

const PRIVATE: readonly (readonly [string, string])[] = [
  ['a private range', 'https://10.20.30.40/api'],
  ['another private range', 'https://192.168.1.10:8443/api'],
  ['loopback', 'https://127.0.0.1/api'],
  ['the metadata address', 'https://169.254.169.254/api'],
  ['an IPv4 address inside an IPv6 one', 'https://[::ffff:10.0.0.1]/api'],
  ['IPv6 loopback', 'https://[::1]/api'],
  ['a unique local IPv6 address', 'https://[fd00::1]/api'],
  ['a name that resolves inside', 'https://inside.demo-shop.example/api'],
  ['a name that resolves both outside and inside', 'https://mixed.demo-shop.example/api'],
  ['a local name', 'https://localhost/api'],
  ['a public address over plain http', 'http://orders.demo-shop.example/api'],
];

for (const [what, location] of PRIVATE) {
  test(`a connector at ${what} is refused before anything is sent`, async () => {
    const made = bench({ hosts: { 'inside.demo-shop.example': [{ address: '172.16.5.5', family: 4 }], 'mixed.demo-shop.example': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }] } });
    await made.installConnector({ ...CONNECTOR, location });
    await made.installBinding(LOOKUP_BINDING);

    const outcome = await made.request();
    assert.equal(failedWith(outcome), 'forbidden');
    assert.equal(made.system.calls.length, 0, 'the system was never called');
    assert.equal(made.secrets.asked.length, 0, 'the credential was not even fetched');
    const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
    assert.deepEqual([receipt['stage'], receipt['outcome'], receipt['errorCode']], ['binding', 'refused', 'forbidden']);
    assert.equal(JSON.stringify(outcome).includes(new URL(location).hostname.replace(/^\[|\]$/g, '')), false, 'the caller is not told the address');
  });
}

test('masked fields never leave the gateway: not in a result, a receipt, a ledger entry, a stored record or an error', async () => {
  const made = await connected();
  const outcomes: unknown[] = [];

  const read = await made.request();
  outcomes.push(read);
  assert.equal(read.status, 'executed');
  const result = (read as { result: JsonObject }).result;
  const customer = result['customer'] as JsonObject;
  assert.equal(customer['card'], '****1111');
  assert.equal(customer['email'], '[redacted]');
  assert.equal('nationalId' in customer, false, 'a dropped field is not there at all');
  assert.match(((result['lines'] as JsonObject[])[0] as JsonObject)['note'] as string, /^sha-256:[A-Za-z0-9_-]{43}$/);
  // The receipt names the digest of the result as the system gave it; the result itself is not there.
  assert.equal(typeof (made.ledger.receipt(read.receiptId) as unknown as JsonObject)['resultHash'], 'object');

  // The same request again is answered from the request's own record: what is kept there is masked too.
  const key = 'key-masked-replay';
  outcomes.push(await made.request({ idempotencyKey: key }), await made.request({ idempotencyKey: key }));
  assert.equal(made.system.gets(), 2, 'the repeated key did not reach the system again');

  // A confirmed write whose answer carries the card.
  const done = await made.confirm(tokenOf(await refund(made)));
  outcomes.push(done);
  assert.equal(done.status, 'executed');

  // A system that puts the card into its error answer, and one that sends what cannot be read.
  outcomes.push(await made.request({ args: { orderId: 'o-404' } }));
  made.system.instead = () => ({ status: 200, headers: {}, body: new TextEncoder().encode(`not json ${CARD} ${EMAIL}`) });
  outcomes.push(await made.request());
  made.system.instead = () => reply(500, { error: `failed for ${CARD}`, nationalId: NATIONAL_ID });
  outcomes.push(await made.request());
  assert.deepEqual(outcomes.slice(-3).map((outcome) => failedWith(outcome as ActionOutcome)), ['not_found', 'unavailable', 'unavailable']);

  const kept = everythingKept(made, outcomes);
  for (const secret of [CARD, EMAIL, NATIONAL_ID, 'orders-system-credential-1']) assert.equal(kept.includes(secret), false, `${secret} was kept or returned`);
  // What the check looks through does hold the things it should: the masked card, the receipts, the stored outcome.
  assert.ok(kept.includes('****1111') && kept.includes('execution') && kept.includes('actions.requests'));
});

test('a result is not returned when the rules that hide its fields cannot be read', async () => {
  const made = await connected();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [{ path: 'customer/card', strategy: 'drop' }] });

  const outcome = await made.request();
  assert.equal(failedWith(outcome), 'binding_missing');
  assert.equal(made.system.calls.length, 0, 'nothing is fetched that could not be hidden');
});

test('a binding can hide more than the action does, never less', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, settings: { resultMasking: [{ path: '/total', strategy: 'redact' }] } });

  const outcome = await made.request();
  const result = (outcome as { result: JsonObject }).result;
  assert.equal(result['total'], '[redacted]');
  assert.equal((result['customer'] as JsonObject)['card'], '****1111', 'the masks of the action still apply');
  await assert.rejects(made.installBinding({ ...REFUND_BINDING, settings: { resultMasking: [{ path: '/x', strategy: 'show' }] } }), { code: 'validation_failed' });
});
