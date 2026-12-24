/** Time limits, giving up, output caps, and the tenant context of streams. No real time passes. */
import { ErrorCodes, currentTenant, tenantScope, withTenant, type ModelStreamEvent } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HELLO, HOTEL, SHOP, body, chat, collect, configOf, events, json, pushed, refuses, settle, tenantOf, textIn, world } from './fakes.js';

const one = configOf({ tasks: { compose: ['large'] }, limits: { attempts: 1, attemptTimeoutMs: 30_000, idleTimeoutMs: 10_000, callTimeoutMs: 50_000 } });
/** Fails at once where a missing limit would otherwise leave the test waiting for ever. */
async function over(task: Promise<unknown>): Promise<void> {
  let ended = false;
  void task.then(() => (ended = true), () => (ended = true));
  await settle();
  assert.equal(ended, true, 'the call has not ended');
  await task;
}

const never = (): Promise<Response> => new Promise(() => undefined);

test('a provider that never answers is given up after the time of an attempt, and the whole call after its own', async () => {
  const w = world({ config: one, answer: never });
  const waiting = refuses(w.ask(), ErrorCodes.TIMEOUT, 'timeout');
  await settle();
  await w.time.advance(29_999);
  assert.equal(w.net.sent[0]?.init.signal.aborted, false);
  await w.time.advance(1);
  await over(waiting);
  assert.equal(w.net.sent[0]?.init.signal.aborted, true);
  // With a second route, the call as a whole ends at 50 seconds, not at 60.
  const two = world({ config: configOf({ limits: { attempts: 1, attemptTimeoutMs: 30_000, callTimeoutMs: 50_000 } }), answer: never });
  const both = refuses(two.ask(), ErrorCodes.TIMEOUT, 'timeout');
  await settle();
  await two.time.advance(30_000);
  assert.equal(two.net.sent.length, 2);
  await two.time.advance(20_000);
  await over(both);
  assert.deepEqual(two.ledger.refusals(), ['timeout']);
});

test('a request can ask for less time, never for more', async () => {
  const w = world({ config: one, answer: never });
  const short = refuses(w.ask({ timeoutMs: 6000 }), ErrorCodes.TIMEOUT, 'timeout');
  await settle();
  await w.time.advance(6000);
  await over(short);
});

test('a stream that goes silent is given up, one that is slow but alive is not', async () => {
  const part = pushed();
  const w = world({ config: one, answer: () => part.response });
  const got: ModelStreamEvent[] = [];
  const reading = refuses(w.as(async (scope) => { for await (const event of w.gateway.model.stream(scope, HELLO)) got.push(event); }), ErrorCodes.TIMEOUT, 'stalled');
  await settle();
  for (const text of ['a ', 'b ']) {
    await w.time.advance(9000);
    part.push(events([text], false));
    await settle();
  }
  assert.equal(textIn(got), 'a b ');
  await w.time.advance(10_000);
  await over(reading);
  assert.equal(part.state.cancelled, true);
  assert.equal(w.time.pending, 0);
});

test('a caller that gives up ends the request, and no other is made', async () => {
  const w = world({ answer: never });
  const stop = new AbortController();
  const waiting = refuses(w.ask({ signal: stop.signal }), ErrorCodes.TIMEOUT, 'aborted');
  await settle();
  stop.abort();
  await over(waiting);
  assert.equal(w.net.sent.length, 1);
  assert.deepEqual(w.ledger.refusals(), []);
  await refuses(w.ask({ signal: AbortSignal.abort() }), ErrorCodes.TIMEOUT, 'aborted');
  assert.equal(w.net.sent.length, 1, 'nothing was sent for a call that was over before it began');
});

test('a stream belongs to the tenant it was asked for, whoever reads it', async () => {
  const w = world({ answer: () => body(events(['To [ANON_EMAIL_1]'])) });
  const open = (id: string): AsyncIterable<ModelStreamEvent> => withTenant(tenantOf(id), () => w.gateway.model.stream(tenantScope(id), { ...HELLO, messages: [{ role: 'user', content: 'a@b.example' }] }));
  assert.equal(textIn(await collect(open(SHOP))), 'To a@b.example', 'read outside any flow');
  await withTenant(tenantOf(HOTEL), async () => {
    assert.equal(textIn(await collect(open.call(null, HOTEL))), 'To a@b.example');
    assert.equal(currentTenant().id, HOTEL);
  });
  const stream = open(SHOP);
  await withTenant(tenantOf(HOTEL), () => collect(stream));
  assert.deepEqual([w.usage(SHOP).length, w.usage(HOTEL).length], [2, 1]);
});

test('output caps: the smallest of all limits is asked for, and holds for bytes of what comes back', async () => {
  const defaults = { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 500, maxOutputBytes: 10, taskOutputTokens: { compose: 300 } };
  const w = world({ config: configOf({ defaults }), answer: () => json(chat('ééééééé')) });
  const response = await w.ask({ maxOutputTokens: 9999 });
  assert.equal(w.net.bodies()[0]?.['max_tokens'], 300);
  assert.deepEqual([response.content, response.finishReason], ['ééééé', 'length']);
  await w.ask({ maxOutputTokens: 7 });
  assert.equal(w.net.bodies()[1]?.['max_tokens'], 7);

  const part = pushed();
  const streaming = world({ config: configOf({ defaults }), answer: () => part.response });
  part.push(events(['12345', '67890', 'more', 'and more'], false));
  const reading = streaming.read();
  await over(reading);
  const list = await reading;
  assert.equal(textIn(list), '1234567890');
  const last = list.at(-1);
  assert.equal(last?.kind === 'done' && last.response.finishReason, 'length');
  await settle();
  assert.equal(part.state.cancelled, true, 'the provider is not read any further');
  await refuses(world({ config: configOf({ defaults }), answer: () => json(chat('{"a":"0123456789"}')) }).ask({ output: { name: 'a', schema: { type: 'object' } } }), ErrorCodes.UNAVAILABLE);
});

test('a stream of structured output gives no text before the whole was checked', async () => {
  const output = { name: 'a', schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] } } as const;
  const w = world({ answer: () => body(events(['{"n"', ':1}'])) });
  const list = await w.read({ output });
  assert.deepEqual(list.map((event) => event.kind), ['done']);
  assert.deepEqual(list[0]?.kind === 'done' && list[0].response.structured, { n: 1 });
  await refuses(world({ answer: () => body(events(['{"n":"x"}'])) }).read({ output }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
});
