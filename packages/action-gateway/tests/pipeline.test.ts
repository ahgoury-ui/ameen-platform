/**
 * The pipeline stage by stage: what refuses a request before anything runs, what a request is
 * counted as, and what is recorded. Holds the items earlier work packages handed to this one:
 * request ids and single execution, the session a confirmation is counted under, the policy
 * version in every receipt, the argument checks and the identity arguments.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionOutcome, type JsonObject, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { AGENT, CUSTOMER, HOTEL, LOOKUP, LOOKUP_BINDING, REFUND, SHOP, START, connected, iso, tenant, tokenOf, type Bench } from './fakes.js';

const REFUND_ARGS = { orderId: 'o-1', total: '120.00' };
const refund = (made: Bench, more: Parameters<Bench['request']>[0] = {}): Promise<ActionOutcome> => made.request({ actionId: 'orders.refund', args: REFUND_ARGS, ...more });
const code = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);
const receiptOf = (made: Bench, outcome: ActionOutcome): JsonObject => made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
const stageOf = (made: Bench, outcome: ActionOutcome): string => `${String(receiptOf(made, outcome)['stage'])}/${String(receiptOf(made, outcome)['outcome'])}/${String(receiptOf(made, outcome)['errorCode'])}`;

test('every request gets its own id, and one request never executes twice', async () => {
  const made = await connected();
  await made.request();
  await made.request();
  const ids = made.policy.requests.map((request) => request.requestId);
  assert.equal(new Set(ids).size, 2, 'two requests, two ids');
  assert.ok(ids.every((id) => typeof id === 'string' && id.startsWith('req_')));

  // The same key again: the first outcome, and neither policy nor the system hears of it.
  const first = await made.request({ idempotencyKey: 'key-once' });
  const again = await made.request({ idempotencyKey: 'key-once', turnId: 'turn-9' });
  assert.deepEqual(again, first);
  assert.equal(made.system.gets(), 3);
  assert.equal(made.policy.requests.length, 3);
  assert.equal(made.ledger.receipts.length, 3, 'a replay writes no second receipt');
});

test('the same request arriving several times at once executes once', async () => {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });

  const outcomes = await Promise.all([1, 2, 3, 4].map(() => refund(made, { idempotencyKey: 'key-race' })));
  assert.equal(made.system.posts(), 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'executed').length, 1);
  assert.deepEqual(outcomes.filter((outcome) => outcome.status !== 'executed').map(code), ['conflict', 'conflict', 'conflict']);
  assert.equal(new Set(made.policy.requests.map((request) => request.requestId)).size, 1, 'policy was asked about one request');
  // Once it has ended, the key gives the first outcome.
  assert.equal((await refund(made, { idempotencyKey: 'key-race' })).status, 'executed');
  assert.equal(made.system.posts(), 1);
});

test('a key that is used for a different request is refused, not answered with the other outcome', async () => {
  const made = await connected();
  await made.request({ idempotencyKey: 'key-a' });

  for (const other of [{ args: { orderId: 'o-2' } }, { sessionId: 'sess-other' }, { customer: { id: 'cust-8', authLevel: 'authenticated' } as const }, { actor: { kind: 'agent', id: 'another-agent' } as const }]) {
    const outcome = await made.request({ idempotencyKey: 'key-a', ...other });
    assert.equal(code(outcome), 'conflict');
    assert.equal(stageOf(made, outcome), 'precondition/refused/conflict');
  }
  assert.equal(made.system.gets(), 1);
});

test('a confirmation is decided as the request it confirms: same id, session, actor and arguments', async () => {
  const made = await connected();
  const token = tokenOf(await refund(made));
  assert.equal(made.policy.requests.length, 1);

  await made.confirm(token);
  const [proposed, confirmed] = made.policy.requests;
  assert.equal(made.policy.requests.length, 2);
  assert.equal(confirmed?.requestId, proposed?.requestId, 'a limit that counts requests counts this one once');
  assert.deepEqual([confirmed?.sessionId, confirmed?.actor, confirmed?.args], [proposed?.sessionId, proposed?.actor, proposed?.args]);
  assert.deepEqual(confirmed?.actor, AGENT, 'not the actor of the turn that carried the answer');
  assert.deepEqual(confirmed?.args, { orderId: 'o-1', total: '120.00', customerId: 'cust-7' });
});

test('under dual control the second person answers from their own session, and the decision is still on the request', async () => {
  const made = await connected();
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { dualControl: true } });
  const supervisor: Principal = { kind: 'staff', id: 'staff-sara', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: ['supervisor'], scopes: [], authenticatedAt: iso(START) };
  made.identity.permissions.set('staff-sara', ['actions.confirm']);
  made.identity.permissions.set('staff-nopermission', []);
  const answer = (principal: Principal, more: JsonObject = {}): Parameters<Bench['confirm']>[1] => ({ actor: { kind: 'staff', id: principal.id }, principal, sessionId: 'staff-session', customer: { authLevel: 'anonymous' }, ...more });
  const token = tokenOf(await refund(made));

  // The customer who asked cannot be the second person, nor can staff without the permission, nor someone from another tenant.
  assert.equal(code(await made.confirm(token)), 'confirmation_invalid');
  assert.equal(code(await made.confirm(token, answer({ ...supervisor, id: 'staff-nopermission' }))), 'confirmation_invalid');
  assert.equal(code(await made.confirm(token, answer({ ...supervisor, tenantId: HOTEL as TenantId }))), 'confirmation_invalid');
  assert.equal(code(await made.confirm(token, answer({ ...supervisor, expiresAt: iso(START - 1) }))), 'confirmation_invalid');
  assert.equal(made.system.calls.length, 0);

  const done = await made.confirm(token, answer(supervisor));
  assert.equal(done.status, 'executed');
  assert.deepEqual([made.policy.requests[1]?.sessionId, made.policy.requests[1]?.requestId], ['sess-1', made.policy.requests[0]?.requestId]);
  assert.deepEqual(made.policy.requests[1]?.customer, { id: 'cust-7', authLevel: 'authenticated' }, 'the customer of the request, at the level the request was made at');
  const proof = receiptOf(made, done)['confirmation'] as JsonObject;
  assert.deepEqual([proof['method'], proof['confirmedBy']], ['dual_control', { kind: 'staff', id: 'staff-sara' }]);
});

test('under dual control whoever asked cannot approve their own request', async () => {
  const made = await connected();
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { dualControl: true } });
  const asker: Principal = { kind: 'staff', id: 'staff-omar', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: iso(START) };
  made.identity.permissions.set('staff-omar', ['actions.confirm']);
  const token = tokenOf(await refund(made, { actor: { kind: 'staff', id: 'staff-omar' }, principal: asker }));

  const outcome = await made.confirm(token, { actor: { kind: 'staff', id: 'staff-omar' }, principal: asker, sessionId: 'staff-session' });
  assert.equal(code(outcome), 'confirmation_invalid');
  assert.equal(made.system.calls.length, 0);
});

test('the policy version of the decision is in every receipt that follows a decision', async () => {
  const made = await connected();
  made.policy.version = 'rules-2026-12';
  const outcomes: ActionOutcome[] = [await made.request()];
  for (const effect of ['deny', 'step_up', 'escalate'] as const) {
    made.policy.answer = () => effect;
    outcomes.push(await made.request());
  }
  made.policy.answer = () => 'allow';
  const asked = await refund(made);
  outcomes.push(asked, await made.confirm(tokenOf(asked), { sessionId: 'sess-2' }), await made.confirm(tokenOf(asked)));
  const declined = await refund(made);
  outcomes.push(declined, await made.confirm(tokenOf(declined), { accepted: false }));
  made.packs.defaults.clear();
  outcomes.push(await made.request({ actionId: 'orders.lookup' }, HOTEL));

  assert.deepEqual(outcomes.map((outcome) => outcome.status), ['executed', 'denied', 'step_up_required', 'escalated', 'confirmation_required', 'failed', 'executed', 'confirmation_required', 'declined', 'failed']);
  assert.deepEqual(made.ledger.kinds(), ['execution/executed', 'policy/refused', 'policy/step_up_required', 'policy/escalated', 'policy/awaiting_confirmation', 'confirmation/refused', 'execution/executed', 'policy/awaiting_confirmation', 'confirmation/declined', 'binding/refused']);
  for (const receipt of made.ledger.receipts as unknown as JsonObject[]) {
    const policy = receipt['policy'] as JsonObject;
    assert.equal(policy['version'], 'rules-2026-12', `${String(receipt['stage'])}/${String(receipt['outcome'])}`);
    assert.equal(policy['decidedAt'], '2026-12-24T08:00:00.000Z');
    assert.ok(Array.isArray(policy['reasons']) && policy['reasons'].length > 0);
  }
  const denied = outcomes[1] as Extract<ActionOutcome, { status: 'denied' }>;
  assert.deepEqual([denied.reasons, denied.error.code], [[{ code: 'rule', ruleId: 'r-1' }], 'policy_denied']);
  assert.equal((outcomes[2] as Extract<ActionOutcome, { status: 'step_up_required' }>).requiredAuthLevel, 'step_up');
});

test('no decision is never an allow: policy that is down or says something unreadable refuses', async () => {
  const made = await connected();
  const answers = ['unavailable', null, { effect: 'allow', reasons: [] }, { effect: 'permit' }, { effect: 'allow', policyVersion: '' }, { effect: 'confirm', confirmation: 'yes' }, { effect: 'step_up', requiredAuthLevel: 'whatever' }] as const;
  for (const answer of answers) {
    made.policy.answer = () => answer as never;
    const outcome = await made.request();
    assert.equal(code(outcome), 'unavailable');
    const receipt = receiptOf(made, outcome);
    assert.deepEqual([receipt['stage'], receipt['outcome'], receipt['policy']], ['precondition', 'refused', undefined], 'refused before a decision, with no policy block');
  }
  assert.equal(made.system.calls.length, 0);
});

test('what the action requires cannot be taken away by a decision', async () => {
  const made = await connected();
  // Policy allows; the action is a write of high risk, so the customer is asked all the same.
  assert.equal((await refund(made)).status, 'confirmation_required');
  // An action that always asks, even for a read of low risk.
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, confirmation: 'always' });
  const asked = await made.request();
  assert.equal(asked.status, 'confirmation_required');
  assert.deepEqual(((receiptOf(made, asked)['policy'] as JsonObject)['reasons'] as JsonObject[]).at(-1), { code: 'action_requires_confirmation' });
  // A write of medium risk that policy allows runs without asking.
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  assert.equal((await refund(made)).status, 'executed');
  assert.equal(made.system.posts(), 1);
});

test('a confirmation is refused when the rules, the action or the decision changed since the customer was asked', async () => {
  const cases: readonly (readonly [string, (made: Bench) => void, string])[] = [
    ['the rule set is another version', (made) => void (made.policy.version = 'rules-2'), 'confirmation_invalid'],
    ['the action is another version', (made) => void made.packs.actions.set(REFUND.id, { ...REFUND, version: '2' }), 'confirmation_invalid'],
    ['the action is gone', (made) => void made.packs.actions.delete(REFUND.id), 'confirmation_invalid'],
    ['policy now denies', (made) => void (made.policy.answer = () => 'deny'), 'policy_denied'],
    ['policy now escalates', (made) => void (made.policy.answer = () => 'escalate'), 'policy_denied'],
  ];
  for (const [what, change, expected] of cases) {
    const made = await connected();
    const token = tokenOf(await refund(made));
    change(made);
    const outcome = await made.confirm(token);
    assert.equal(code(outcome), expected, what);
    assert.equal(stageOf(made, outcome), `confirmation/refused/${expected}`, what);
    // The token is used up: putting things back does not revive it.
    made.policy.version = 'rules-1';
    made.policy.answer = () => 'allow';
    made.packs.actions.set(REFUND.id, REFUND);
    assert.deepEqual(await made.confirm(token), outcome, what);
    assert.equal(made.system.calls.length, 0, what);
  }
});

test('a confirmation that policy cannot decide now, or that needs a stronger sign-in, keeps its token', async () => {
  const made = await connected();
  const token = tokenOf(await refund(made));

  made.policy.answer = () => 'unavailable';
  assert.equal(code(await made.confirm(token)), 'unavailable');
  made.policy.answer = () => 'step_up';
  assert.equal(code(await made.confirm(token)), 'unauthenticated');
  assert.equal(made.system.calls.length, 0);
  made.policy.answer = () => 'allow';
  assert.equal((await made.confirm(token)).status, 'executed');
});

test('a confirmation expires, and a declined one cannot be accepted afterwards', async () => {
  const made = await connected();
  const asked = await refund(made);
  assert.equal((asked as Extract<ActionOutcome, { status: 'confirmation_required' }>).confirmation.expiresAt, iso(START + 600_000));
  made.clock.advance(600_000);
  const late = await made.confirm(tokenOf(asked));
  assert.equal(stageOf(made, late), 'confirmation/refused/confirmation_invalid');

  // Policy may shorten or lengthen the time, within bounds.
  made.policy.answer = () => ({ effect: 'confirm', confirmation: { expiresInMs: 1 } });
  const short = await refund(made);
  assert.equal((short as Extract<ActionOutcome, { status: 'confirmation_required' }>).confirmation.expiresAt, iso(made.clock.now() + 30_000));
  made.policy.answer = () => 'allow';

  const declined = await made.confirm(tokenOf(short), { accepted: false });
  assert.equal(declined.status, 'declined');
  assert.deepEqual(await made.confirm(tokenOf(short)), declined, 'a later yes is told that the answer was no');
  for (const notYes of ['true', 1, undefined]) {
    const other = await refund(made);
    assert.equal((await made.confirm(tokenOf(other), { accepted: notYes as never })).status, 'declined', 'anything but a plain yes is a no');
  }
  assert.equal(made.system.calls.length, 0);
});

/** Fields that feed policy when the answer comes, or say what was decided: none can be changed in storage either. */
const UNDER_THE_SEAL: readonly JsonObject[] = [{ channel: { kind: 'voice' } }, { strategyLevel: 'L1' }, { idempotencyKey: 'key-of-another' }, { createdAt: iso(START - 1) }, { policy: { version: 'rules-1', effect: 'confirm', reasons: [{ code: 'other' }], decidedAt: iso(START) } }, { persons: [] }, { added: true }];

test('a token that is not one, and a pending action that was edited in storage, match nothing', async () => {
  const made = await connected();
  for (const token of ['', 'cfm_', 'cfm_unknown', 'x'.repeat(5000), 7, null]) {
    const outcome = await made.confirm(token as never);
    assert.equal(stageOf(made, outcome), 'token/refused/confirmation_invalid');
  }

  for (const edit of [{ sessionId: 'sess-2' }, { customerId: 'cust-8' }, { args: { orderId: 'o-1', total: '9999.00', customerId: 'cust-7' } }, { expiresAt: iso(START + 86_400_000) }, { method: 'dual_control' }, { authLevel: 'step_up' }, ...UNDER_THE_SEAL]) {
    const token = tokenOf(await refund(made));
    const [row] = made.storage.rows(SHOP, 'actions.pending').slice(-1);
    made.storage.tamper(SHOP, 'actions.pending', row?.key ?? '', (value) => ({ ...(value as JsonObject), ...edit }));
    const outcome = await made.confirm(token, { sessionId: (edit as { sessionId?: string }).sessionId ?? 'sess-1' });
    assert.equal(stageOf(made, outcome), 'token/refused/confirmation_invalid', JSON.stringify(edit));
  }
  assert.equal(made.system.calls.length, 0);
});

test('a request without a tenant flow, for a tenant that is not active, or with a made-up scope goes nowhere', async () => {
  const made = await connected();
  const request = { actionId: 'orders.lookup', args: { orderId: 'o-1' }, actor: AGENT, customer: CUSTOMER, channel: { kind: 'web' }, sessionId: 'sess-1', turnId: 'turn-1', strategyLevel: 'L3', idempotencyKey: 'key-t' } as const;

  // Outside the tenant's flow the gateway does not know the tenant: its mode, its region, its ceiling.
  const outside = await made.gateway.request(tenantScope(SHOP), request);
  assert.equal(stageOf(made, outside), 'resolution/refused/tenant_missing');

  made.tenants.set(SHOP, tenant(SHOP, 'live', { status: 'suspended' }));
  assert.equal(stageOf(made, await made.request()), 'resolution/refused/forbidden');
  made.tenants.set(SHOP, tenant(SHOP));

  await assert.rejects(made.gateway.request({} as TenantScope, request), { code: 'tenant_scope_violation' });
  await assert.rejects(made.gateway.confirm({ tenantId: SHOP } as unknown as TenantScope, { token: 'cfm_x', accepted: true, actor: AGENT, customer: CUSTOMER, sessionId: 's', turnId: 't' }), { code: 'tenant_scope_violation' });
  assert.equal(made.system.calls.length, 0);
  assert.equal(made.policy.requests.length, 0);
});

test('an unknown action, an unusable definition and a request that is not one are refused at resolution', async () => {
  const made = await connected();
  assert.equal(stageOf(made, await made.request({ actionId: 'orders.unknown' })), 'resolution/refused/not_found');
  made.packs.actions.set('orders.odd', { ...LOOKUP, id: 'orders.odd', access: 'delete' as never });
  assert.equal(stageOf(made, await made.request({ actionId: 'orders.odd' })), 'resolution/refused/not_found');
  made.packs.failing = true;
  assert.equal(stageOf(made, await made.request()), 'resolution/refused/unavailable');
  made.packs.failing = false;

  for (const broken of [{ actor: undefined }, { actor: { kind: 'wizard', id: 'x' } }, { args: 'orderId=o-1' }, { args: [] }, { sessionId: '' }, { turnId: 7 }, { idempotencyKey: '' }, { customer: { authLevel: 'certain' } }, { channel: undefined }, { strategyLevel: 'L9' }, { actionId: 12 }]) {
    const outcome = await made.request(broken as never);
    assert.equal(stageOf(made, outcome), 'resolution/refused/validation_failed', JSON.stringify(broken));
  }
  assert.equal(made.system.calls.length, 0);
  assert.equal(made.policy.requests.length, 0, 'policy is not asked about what is not a request');
});

test('arguments are checked against the slots of the action before policy sees them', async () => {
  const made = await connected();
  const bad: readonly JsonObject[] = [
    {},
    { orderId: 7 },
    { orderId: 'o-1', extra: true },
    { orderId: 'order-1' },
    { orderId: ['o-1'] },
    { orderId: { $ne: null } },
    { orderId: 'o-1', __proto__: null, constructor: 'x' },
    { orderId: `o-${'1'.repeat(5000)}` },
  ];
  for (const args of bad) {
    const outcome = await made.request({ args });
    assert.equal(stageOf(made, outcome), 'validation/refused/validation_failed', JSON.stringify(args).slice(0, 80));
    assert.deepEqual(receiptOf(made, outcome)['action'], { id: 'orders.lookup', version: '1', access: 'read', riskTier: 'low' });
  }
  for (const args of [{ orderId: 'o-1', total: '501' }, { orderId: 'o-1', total: '-1' }, { orderId: 'o-1', total: '1e3' }, { orderId: 'o-1', total: true }]) {
    assert.equal(stageOf(made, await refund(made, { args })), 'validation/refused/validation_failed', JSON.stringify(args));
  }
  assert.equal(made.policy.requests.length, 0);
  assert.equal(made.system.calls.length, 0);
  assert.equal(stageOf(made, await made.request({ args: { orderId: 'o-1', big: 'x'.repeat(40_000) } })), 'validation/refused/validation_failed');
});

test('an argument that names whose data is touched is set by the gateway from the authenticated customer', async () => {
  const made = await connected();
  // Left out, or the caller's own id: the gateway's value is what runs and what policy sees.
  await made.request({ args: { orderId: 'o-1' } });
  await made.request({ args: { orderId: 'o-1', customerId: 'cust-7' } });
  assert.deepEqual(made.policy.requests.map((request) => request.args['customerId']), ['cust-7', 'cust-7']);
  assert.deepEqual(made.system.calls.map((call) => call.path), ['/api/orders/o-1?customer=cust-7', '/api/orders/o-1?customer=cust-7']);

  // Someone else's id, whoever put it there: refused and recorded, never silently corrected.
  const other = await made.request({ args: { orderId: 'o-1', customerId: 'cust-8' } });
  assert.equal(stageOf(made, other), 'validation/refused/validation_failed');

  // A customer who is not identified cannot use such an action at all.
  for (const customer of [{ authLevel: 'anonymous' }, { id: 'cust-7', authLevel: 'anonymous' }, { authLevel: 'authenticated' }, { id: 'line:whatsapp:abc', authLevel: 'identified' }, { id: 'line:whatsapp:abc', authLevel: 'authenticated' }] as const) {
    assert.equal(stageOf(made, await made.request({ customer })), 'precondition/refused/unauthenticated', JSON.stringify(customer));
  }
  assert.equal(made.system.calls.length, 2);
  assert.equal(made.policy.requests.length, 2);
});

test('a strategy level below what the action needs, or above what the tenant allows, is refused before policy', async () => {
  const made = await connected();
  assert.equal(stageOf(made, await refund(made, { strategyLevel: 'L2' })), 'precondition/refused/forbidden');
  made.tenants.set(SHOP, tenant(SHOP, 'live', { autonomyCeiling: 'L2' }));
  assert.equal(stageOf(made, await refund(made, { strategyLevel: 'L3' })), 'precondition/refused/forbidden');
  assert.equal(made.policy.requests.length, 0);
});

test('without a receipt there is no outcome, and a receipt that could not be written is completed by the same request', async () => {
  const made = await connected();
  made.ledger.failingReceipt = () => true;
  // A refusal that cannot be recorded is an error of the call.
  await assert.rejects(made.request({ actionId: 'orders.unknown' }), { code: 'unavailable' });
  assert.equal(made.ledger.attempts, 3, 'the write is tried again with the same body');

  // A confirmation cannot be asked for when the receipt that issues the token cannot be written: no token goes out.
  await assert.rejects(refund(made), { code: 'unavailable' });
  assert.deepEqual(made.storage.rows(SHOP, 'actions.pending'), []);

  // A read that ran but could not be recorded: the caller gets an error, and the same key completes the record without running again.
  await assert.rejects(made.request({ idempotencyKey: 'key-r' }), { code: 'unavailable' });
  assert.equal(made.system.gets(), 1);
  assert.equal(made.ledger.receipts.length, 0);
  made.ledger.failingReceipt = undefined;
  const outcome = await made.request({ idempotencyKey: 'key-r' });
  assert.equal(outcome.status, 'executed');
  assert.equal(made.system.gets(), 1, 'not executed a second time');
  assert.deepEqual(made.ledger.kinds(), ['execution/executed']);
  assert.equal(made.ledger.receipts[0]?.id, outcome.receiptId);
  assert.equal(made.storage.rows(SHOP, 'actions.requests').some(({ row }) => 'receipt' in (row.value as JsonObject)), false, 'the kept body is removed once written');
});

test('a request is refused when its record cannot be kept, before policy is asked', async () => {
  const made = await connected();
  made.storage.failing = (call, where) => call === 'kv.set' && where === 'actions.requests';
  assert.equal(stageOf(made, await made.request()), 'precondition/refused/unavailable');
  assert.equal(made.policy.requests.length, 0);
  assert.equal(made.system.calls.length, 0);

  // A pending action that cannot be stored: no confirmation is asked for.
  made.storage.failing = (call, where) => call === 'kv.set' && where === 'actions.pending';
  assert.equal(stageOf(made, await refund(made)), 'precondition/refused/unavailable');
});

test('requests of two tenants do not meet: the same key and the same token mean nothing next door', async () => {
  const made = await connected();
  await made.installConnector(undefined, HOTEL);
  await made.installBinding(LOOKUP_BINDING, HOTEL);

  const shop = await made.request({ idempotencyKey: 'shared-key' });
  const hotel = await made.request({ idempotencyKey: 'shared-key' }, HOTEL);
  assert.equal(shop.status, 'executed');
  assert.equal(hotel.status, 'executed');
  assert.notEqual(hotel.receiptId, shop.receiptId);
  assert.equal(made.system.gets(), 2, 'each tenant ran its own request');
  assert.deepEqual([receiptOf(made, shop)['tenantId'], receiptOf(made, hotel)['tenantId']], [SHOP, HOTEL]);
});
