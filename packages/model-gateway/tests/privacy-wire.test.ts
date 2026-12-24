/**
 * Acceptance: no raw personal data in any outbound request. These tests plant personal values in
 * every place a call has, take every path a call can take, and read what went over the wire.
 */
import { ErrorCodes, type ModelMessage, type ModelRequest } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PII, assertNoPii } from './pii.js';
import { SHOP, body, chat, configOf, events, json, refuses, settle, tenantOf, textIn, world, type Answer, type World } from './fakes.js';

const history: ModelMessage[] = [
  { role: 'user', content: `I am ${PII.name}, write to ${PII.email} or call ${PII.phone}` },
  { role: 'assistant', content: `Thank you ${PII.name}.`, toolCalls: [{ id: PII.phone, name: 'customers.lookup', arguments: { email: PII.email, note: `card ${PII.card}` } }] },
  { role: 'tool', toolCallId: PII.phone, name: 'customers.lookup', content: { fullName: PII.name, address: PII.address, account: { accountNumber: PII.account }, phones: [PII.phoneNumber], [PII.email]: true } },
  { role: 'user', content: `Is ${PII.address} right for ${PII.firstName}?` },
];
const LOADED: Partial<ModelRequest> = {
  system: `The customer's email is ${PII.email}.`,
  messages: history,
  tools: [{ name: 'customers.lookup', description: `Example: ${PII.email}`, parameters: { type: 'object', properties: { who: { type: 'string', description: `such as ${PII.phone}` } } } }],
  stop: [PII.email],
  trace: { session: PII.digits, turn: 'turn-1' },
};
const family = (kind: string): Record<string, unknown> => ({
  routes: [{ id: 'first', provider: 'near', model: 'm1', tier: 'large' }, { id: 'second', provider: 'far', model: 'm2', tier: 'large' }],
  tasks: { compose: ['large'] },
  providers: {
    near: { kind, endpoint: 'https://near.example', credentialRef: 'env:K', ...(kind === 'openai-compatible' || kind === 'google' ? {} : { apiVersion: '2026-10-21' }) },
    far: { kind: 'openai-compatible', endpoint: 'https://far.example', credentialRef: 'env:K' },
  },
});

function nothingLeaked(w: World): void {
  assert.ok(w.net.sent.length > 0);
  assertNoPii(w.net.wire());
  assertNoPii(w.storage.dump());
  assertNoPii(JSON.stringify(w.ledger.entries));
}

for (const kind of ['openai-compatible', 'azure-openai', 'anthropic', 'google']) {
  test(`${kind}: every part of a call leaves without personal data, answered whole or in a stream, and through a fallback`, async () => {
    const config = configOf(family(kind));
    const answer: Answer = ({ url }) => (url.startsWith('https://near') ? json({ error: { message: 'no' } }, 503) : url.startsWith('https://far') ? json(chat('Fine')) : json({}, 500));
    const w = world({ config, answer });
    assert.equal((await w.ask(LOADED)).content, 'Fine');
    assert.equal(w.net.sent.length, 2);
    nothingLeaked(w);
    const streaming = world({ config, answer: ({ url }) => (url.startsWith('https://near') ? json({}, 503) : body(events(['Fine']))) });
    assert.equal(textIn(await streaming.read(LOADED)), 'Fine');
    assert.equal(streaming.net.sent.length, 2);
    nothingLeaked(streaming);
  });
}

test('the repeated attempt after a refused key, and after a passing failure, is as clean as the first', async () => {
  const answers = [json({}, 401), json({}, 503), json(chat('Fine'))];
  const w = world({ config: configOf({ limits: { attempts: 3 } }), answer: (_sent, index) => answers[index] as Response });
  await w.ask(LOADED);
  assert.equal(w.net.sent.length, 3);
  assert.equal(new Set(w.net.sent.map(({ init }) => init.body)).size, 1);
  nothingLeaked(w);
});

test('texts for embeddings leave without personal data, and the same text always leaves the same', async () => {
  const w = world({ answer: () => json({ data: [{ index: 0, embedding: [1] }, { index: 1, embedding: [2] }] }) });
  const texts = [`mail ${PII.email} and ${PII.phone}`, `${PII.name} at ${PII.phone}`];
  await w.as((scope) => w.gateway.model.embed(scope, { texts, personalValues: [PII.name] }));
  await w.as((scope) => w.gateway.model.embed(scope, { texts: [...texts].reverse(), personalValues: [PII.name] }));
  const [first, second] = w.net.bodies().map((sent) => sent['input'] as string[]);
  assert.deepEqual(first, [...(second ?? [])].reverse());
  nothingLeaked(w);
});

test('personal values the caller knows are replaced wherever they are, in any case', async () => {
  const w = world();
  await w.ask({ messages: [{ role: 'user', content: `This is ${PII.name.toUpperCase()}. ${PII.firstName} here again.` }], personalValues: [PII.name] });
  assertNoPii(w.net.wire());
  assert.match(w.net.wire(), /ANON_PERSON_1/);
});

test('an answer and the arguments of its tool calls have the real values', async () => {
  const w = world({
    answer: () =>
      json({ choices: [{ finish_reason: 'tool_calls', message: { content: 'I write to [ANON_EMAIL_1].', tool_calls: [{ function: { name: 'customers_lookup', arguments: '{"who":"[ANON_EMAIL_1]","text":"for [ANON_EMAIL_1]"}' } }] } }] }),
  });
  const tools = [{ name: 'customers.lookup', description: 'Finds', parameters: { type: 'object' } }] as const;
  const response = await w.ask({ messages: [{ role: 'user', content: `Mail ${PII.email}` }], tools });
  assert.equal(response.content, `I write to ${PII.email}.`);
  assert.deepEqual(response.toolCalls.map(({ name, arguments: args }) => [name, args]), [['customers.lookup', { who: PII.email, text: `for ${PII.email}` }]]);
});

test('a placeholder the model made up is never shown, and never acted on', async () => {
  const said = world({ answer: () => json(chat('Ask [ANON_EMAIL_7] or [ANON_EMAIL_1]')) });
  assert.equal((await said.ask({ messages: [{ role: 'user', content: PII.email }] })).content, `Ask […] or ${PII.email}`);
  const done = world({ answer: () => json({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ function: { name: 'pay', arguments: '{"to":"[ANON_ACCOUNT_9]"}' } }] } }] }) });
  await refuses(done.ask({ tools: [{ name: 'pay', description: '', parameters: {} }] }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
});

test('a stream puts values back wherever a placeholder is cut in two', async () => {
  const text = 'To [ANON_EMAIL_1], now. ANON_EMAIL_1 again [ok] [ANON';
  for (let at = 1; at < text.length; at += 1) {
    const w = world({ answer: () => body(events([text.slice(0, at), text.slice(at)])) });
    const list = await w.read({ messages: [{ role: 'user', content: PII.email }] });
    assert.equal(textIn(list), `To ${PII.email}, now. ${PII.email} again [ok] [ANON`);
    const last = list.at(-1);
    assert.equal(last?.kind === 'done' && last.response.content, textIn(list));
  }
});

test('a tenant whose record does not say that it need not be anonymised is anonymised', async () => {
  const w = world();
  await w.ask({ messages: [{ role: 'user', content: PII.email }] }, tenantOf(SHOP, { privacy: {} as never }));
  assertNoPii(w.net.wire());
  const open = world();
  await open.ask({ messages: [{ role: 'user', content: PII.email }] }, tenantOf(SHOP, { privacy: { anonymiseModelInput: false } }));
  assert.match(open.net.wire(), new RegExp(PII.email.replace('.', '\\.')));
});

test('the last look at a finished body stops what the replacement missed, on every path', async () => {
  // A field name is structure of a schema and is not replaced, so it is what gets as far as the last look.
  const tools = [{ name: 'save', description: '', parameters: { type: 'object', properties: { [PII.email]: { type: 'string' } } } }];
  const w = world();
  await refuses(w.ask({ tools }), ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  await refuses(w.read({ tools }), ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  await settle();
  assert.equal(w.net.sent.length, 0);
  assert.deepEqual(w.ledger.refusals(), ['personal_data_in_request', 'personal_data_in_request']);
  assertNoPii(JSON.stringify([w.ledger.entries, w.storage.dump()]));
});
