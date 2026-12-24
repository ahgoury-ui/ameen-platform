/** The response cache: per tenant, on anonymised input, and only where it was asked for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '@ameen/kernel';
import { HOTEL, SHOP, body, chat, configOf, events, json, tenantOf, textIn, world, type World } from './fakes.js';
import { PII, assertNoPii } from './pii.js';

const config = configOf({ tasks: { compose: ['large'], classify: ['large'] }, cache: { ttlMs: 60_000, tasks: ['compose'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited', cache: true } });
const cached = (): World => world({ config, answer: () => json(chat('For [ANON_EMAIL_1]')) });
const from = (email: string): Partial<ModelRequest> => ({ messages: [{ role: 'user', content: `I am ${email}` }] });

test('the same question is answered from the cache, each caller with its own values', async () => {
  const w = cached();
  assert.equal((await w.ask(from(PII.email))).route.cached, false);
  const second = await w.ask(from('other@mail.example'));
  assert.equal(second.content, 'For other@mail.example');
  assert.deepEqual([second.route.cached, second.usage.inputTokens, second.usage.cost?.amount], [true, 0, 0]);
  assert.equal(w.net.sent.length, 1);
  assertNoPii(w.storage.dump());
  assert.doesNotMatch(w.storage.dump(), /other@mail/);
  assert.deepEqual(w.usage().map((one) => one['cached']), [false, true]);
  const list = await w.read(from('third@mail.example'));
  assert.equal(textIn(list), 'For third@mail.example');
  assert.equal(w.net.sent.length, 1);
});

test('an entry of one tenant is never served to another', async () => {
  const w = cached();
  await w.ask(from(PII.email));
  assert.equal((await w.ask(from(PII.email), tenantOf(HOTEL))).route.cached, false);
  assert.equal(w.net.sent.length, 2);
  const keys = [...w.storage.kvRows.keys()].filter((key) => key.includes('model.cache')).map((key) => key.split('|').at(-1));
  assert.equal(new Set(keys).size, 2, 'the tenant is part of the key itself, not only of the storage');
});

test('everything that can change the answer changes the entry, and time ends it', async () => {
  const w = cached();
  await w.ask();
  const others: Partial<ModelRequest>[] = [{ system: 'x' }, { temperature: 1 }, { maxOutputTokens: 5 }, { stop: ['x'] }, { output: { name: 'a', schema: {} } }, { messages: [{ role: 'user', content: 'Hello!' }] }];
  for (const [index, other] of others.entries()) {
    await w.ask(other).catch(() => undefined);
    assert.equal(w.net.sent.length, index + 2, JSON.stringify(other));
  }
  const before = w.net.sent.length;
  w.time.clock.advance(59_999);
  await w.ask();
  assert.equal(w.net.sent.length, before);
  w.time.clock.advance(1);
  await w.ask();
  assert.equal(w.net.sent.length, before + 1);
});

test('what is not kept: calls with tools, other tasks, cut answers, streams that failed, tenants that did not ask', async () => {
  const twice = async (w: World, request: Partial<ModelRequest>): Promise<number> => {
    await w.ask(request).catch(() => undefined);
    await w.ask(request).catch(() => undefined);
    return w.net.sent.length;
  };
  assert.equal(await twice(cached(), { tools: [{ name: 'a', description: '', parameters: {} }] }), 2);
  assert.equal(await twice(cached(), { task: 'classify' }), 2);
  assert.equal(await twice(world({ config, answer: () => json({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }) }), {}), 2);
  assert.equal(await twice(world({ config, answer: () => json(chat(`call ${PII.phone}`)) }), {}), 2, 'an answer with personal data in it');
  assert.equal(await twice(world({ config: configOf({ cache: { ttlMs: 60_000, tasks: ['compose'] } }) }), {}), 2);
  const streamed = world({ config, answer: () => body(events(['Hi'])) });
  await streamed.read();
  assert.equal((await streamed.ask()).route.cached, true, 'a finished stream is kept');
});

test('for a tenant without anonymisation, only a call without personal data is kept', async () => {
  const open = tenantOf(SHOP, { privacy: { anonymiseModelInput: false } });
  const w = cached();
  await w.ask(from(PII.email), open);
  await w.ask(from(PII.email), open);
  assert.equal(w.net.sent.length, 2);
  assertNoPii(w.storage.dump());
  const plain = world({ config, answer: () => json(chat('Hi')) });
  await plain.ask({}, open);
  assert.equal((await plain.ask({}, open)).route.cached, true);
});

test('a cache that is down is a cache without the entry', async () => {
  const w = cached();
  w.storage.failing = (call) => call.endsWith('model.cache');
  assert.equal((await w.ask()).route.cached, false);
});
