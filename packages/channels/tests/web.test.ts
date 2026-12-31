import { PlatformError, tenantScope, type Principal, type TurnResponse } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebChannel, readChatBody, readConfirmBody, readConsentBody, readMessagesBody, readSessionBody, type WebInbound } from '../src/index.js';

const SESSION = 'sess_aaaaaaaaaaaaaaaaaaaaaaaa';
const chat = (more: object = {}): object => ({ sessionId: SESSION, idempotencyKey: 'message-1', input: { kind: 'text', text: 'hello' }, ...more });
const refused = (read: () => unknown): void => void assert.throws(read, (error) => error instanceof PlatformError && error.code === 'validation_failed');
const customer = (id: string, tenantId = 'demo-shop'): Principal => ({ kind: 'customer', id, tenantId: tenantId as never, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: '2026-12-24T08:00:00.000Z' });
const inbound = (more: Partial<WebInbound> = {}): WebInbound => ({ sessionId: SESSION, idempotencyKey: 'message-1', input: { kind: 'text', text: 'hello' }, locale: 'en', receivedAt: '2026-12-24T08:00:00.000Z', ...more });

test('a body that names a tenant, a customer or a time is refused as a whole', () => {
  assert.deepEqual(readChatBody(chat({ locale: 'ar-AE' })), { sessionId: SESSION, idempotencyKey: 'message-1', locale: 'ar-AE', input: { kind: 'text', text: 'hello' } });
  for (const field of ['tenantId', 'tenant', 'customer', 'customerId', 'receivedAt', 'principal', 'channel']) refused(() => readChatBody(chat({ [field]: 'x' })));
});

test('a body with a missing, wrong or oversized field is refused, and what was sent is not repeated', () => {
  for (const body of [null, [], 'text', {}, chat({ sessionId: 'short' }), chat({ idempotencyKey: '' }), chat({ idempotencyKey: 7 }), chat({ locale: '../etc' }), chat({ input: { kind: 'text', text: '' } }), chat({ input: { kind: 'text', text: 'x'.repeat(16_001) } }), chat({ input: { kind: 'text', text: 'x', token: 'y' } }), chat({ input: { kind: 'other' } }), chat({ input: { kind: 'ui_action', actionId: 'a b' } })]) refused(() => readChatBody(body));
  let deep: unknown = 1;
  for (let n = 0; n < 5000; n += 1) deep = [deep];
  refused(() => readChatBody(chat({ input: { kind: 'ui_action', actionId: 'fill', value: deep } })));
  assert.throws(() => readChatBody(chat({ sessionId: 'my secret words' })), (error: Error) => !error.message.includes('secret'));
  refused(() => readSessionBody({ sessionId: SESSION, tenant: 'x' }));
});

test('a press on a button reaches the turn with its id and its value; a yes answers by token or by question', () => {
  assert.deepEqual(readChatBody(chat({ input: { kind: 'ui_action', actionId: 'fill', value: { slot: 'order', value: 'DS-10001' } } })).input, { kind: 'ui_action', actionId: 'fill', value: { slot: 'order', value: 'DS-10001' } });
  const confirm = (more: object): object => ({ sessionId: SESSION, idempotencyKey: 'message-2', accepted: true, ...more });
  assert.deepEqual(readConfirmBody(confirm({ token: 'abc.def' })).input, { kind: 'confirmation', token: 'abc.def', accepted: true });
  assert.deepEqual(readConfirmBody(confirm({ question: 'q1' })).input, { kind: 'ui_action', actionId: 'confirm', value: { question: 'q1' } });
  assert.deepEqual(readConfirmBody(confirm({ question: 'q1', accepted: false })).input, { kind: 'ui_action', actionId: 'cancel', value: { question: 'q1' } });
  for (const more of [{}, { token: 'a', question: 'b' }, { token: 'a', accepted: 'yes' }, { token: '' }, { question: { a: 1 } }]) refused(() => readConfirmBody(confirm(more)));
});

test('whoever waits for a person asks with their session and the last message they have, and with nothing else', () => {
  assert.deepEqual(readMessagesBody({ sessionId: SESSION, after: 'case_abc.12', locale: 'ar' }), { sessionId: SESSION, after: 'case_abc.12', locale: 'ar' });
  assert.deepEqual(readMessagesBody({ sessionId: SESSION }), { sessionId: SESSION });
  for (const body of [{}, { sessionId: SESSION, after: 'case_abc' }, { sessionId: SESSION, after: '../x.1' }, { sessionId: SESSION, after: 7 }, { sessionId: SESSION, customerId: 'cust-1' }]) refused(() => readMessagesBody(body));
});

test('what a person wrote goes out with the answer', () => {
  const handoff = { state: 'taken', queue: 'Returns', messages: [{ id: 'case_a.4', at: '2026-12-24T08:00:00.000Z', from: 'person', name: 'Returns', text: '<b>Hello</b>' }], leave: { id: 'leave_case', label: 'Leave' }, askAgainMs: 4000 } as const;
  const response = { tenantId: 'demo-shop', sessionId: SESSION, turnId: 't', status: 'with_person', locale: 'en', text: '', ui: [], citations: [], receiptIds: [], strategyLevel: 'L0', timings: { startedAt: '', finishedAt: '', durationMs: 0 }, handoff } as unknown as TurnResponse;
  const reply = createWebChannel().fromResponse(tenantScope('demo-shop'), response);
  assert.deepEqual([reply.status, reply.handoff], ['with_person', handoff]);
});

test('consent is given to a version that was shown, and can be withdrawn without one', () => {
  assert.deepEqual(readConsentBody({ purpose: 'service', version: '1', granted: true }), { purpose: 'service', granted: true, version: '1' });
  assert.deepEqual(readConsentBody({ purpose: 'service', granted: false }), { purpose: 'service', granted: false });
  refused(() => readConsentBody({ purpose: 'service', granted: true }));
  refused(() => readConsentBody({ purpose: 'service', granted: false, subjectId: 'other' }));
});

test('a turn is for the caller who signed in, in their own tenant; the same key with other content is another message', async () => {
  const channel = createWebChannel();
  const scope = tenantScope('demo-shop');
  const first = await channel.toTurn(scope, inbound(), customer('c-1'));
  assert.deepEqual([first.tenantId, first.customer, first.channel, first.receivedAt], ['demo-shop', { id: 'c-1', authLevel: 'authenticated' }, { kind: 'web' }, '2026-12-24T08:00:00.000Z']);
  const again = await channel.toTurn(scope, inbound({ receivedAt: '2026-12-24T08:00:09.000Z' }), customer('c-1'));
  assert.equal(again.idempotencyKey, first.idempotencyKey);
  assert.notEqual((await channel.toTurn(scope, inbound({ input: { kind: 'text', text: 'other' } }), customer('c-1'))).idempotencyKey, first.idempotencyKey);
  const nobody = await channel.toTurn(scope, inbound(), { ...customer('anonymous'), authLevel: 'anonymous' });
  assert.deepEqual(nobody.customer, { authLevel: 'anonymous' }, 'somebody who is not signed in has no id');
  await assert.rejects(channel.toTurn(scope, inbound(), customer('c-1', 'demo-bank')), { code: 'tenant_scope_violation' });
  await assert.rejects(channel.toTurn(scope, inbound(), { ...customer('s-1'), kind: 'staff' }), { code: 'forbidden' });
});

const response: TurnResponse = {
  tenantId: 'demo-shop' as never, sessionId: SESSION, turnId: 'turn_1', status: 'answered', locale: 'en', text: 'Hi', citations: [], receiptIds: [], strategyLevel: 'L1',
  ui: [{ component: 'info_card', version: 1, props: {}, fallbackText: 'card', actions: [{ id: 'a', label: 'Open', kind: 'link', href: 'javascript:alert(1)' }, { id: 'b', label: 'Site', kind: 'link', href: 'https://shop.example/' }, { id: 'c', label: 'Yes', kind: 'reply', value: 1 }] }],
  timings: { startedAt: 'x', finishedAt: 'y', durationMs: 1 },
};

test('an answer goes out without what is internal, only to its own tenant, and no link leads anywhere but to the web', () => {
  const channel = createWebChannel();
  const reply = channel.fromResponse(tenantScope('demo-shop'), response);
  assert.deepEqual(Object.keys(reply).sort(), ['citations', 'locale', 'receiptIds', 'sessionId', 'status', 'text', 'turnId', 'ui']);
  assert.deepEqual(reply.ui[0]?.actions?.map((action) => action.id), ['b', 'c']);
  assert.throws(() => channel.fromResponse(tenantScope('demo-bank'), response), { code: 'tenant_scope_violation' });
  const done = channel.toEvent(tenantScope('demo-shop'), { kind: 'done', turnId: 'turn_1', response });
  assert.deepEqual([done.event, done.data], ['done', JSON.parse(JSON.stringify(reply))]);
  assert.deepEqual(channel.toEvent(tenantScope('demo-shop'), { kind: 'text_delta', turnId: 'turn_1', text: 'Hi' }), { event: 'text', data: { turnId: 'turn_1', text: 'Hi' } });
});
