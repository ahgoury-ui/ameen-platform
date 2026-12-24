/** Acceptance: when a budget is used up, a cheaper permitted route serves, and when none fits the call is refused. */
import { ErrorCodes, tenantScope, type ModelRequest } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TenantModelSettings } from '../src/index.js';
import { createBudgetBook, dayAt } from '../src/budget.js';
import { FakeStorage, HOTEL, ManualTime, SHOP, body, chat, configOf, events, json, pushed, refuses, settle, tenantOf, world } from './fakes.js';

const limited = (budgets: TenantModelSettings['budgets']): { config: ReturnType<typeof configOf> } => ({ config: configOf({ defaults: { allowedRoutes: '*', budgets } }) });
/** As long as `costly` says it is: a report of more than was sent is not believed. */
const long = (size: number): Pick<ModelRequest, 'messages'> => ({ messages: [{ role: 'user', content: 'x'.repeat(size) }] });
const costly = (): Response => json(chat('Hi', { prompt_tokens: 1000, completion_tokens: 1000 }));

test('budget exhaustion falls back, then refuses', async () => {
  // A call reserves up to 2048 output tokens: about 0.074 on the large route, about 0.0074 on the small one.
  // Each costs 0.04 on the large route and 0.004 on the small one.
  const w = world({ ...limited({ daily: { cost: '0.12' } }), answer: costly });
  const served: string[] = [];
  let refusal: Promise<unknown> | undefined;
  for (let i = 0; i < 20 && !refusal; i += 1) {
    const call = w.ask(long(1000));
    await call.then((response) => served.push(response.route.modelRef), () => void (refusal = call));
  }
  assert.deepEqual(served, ['large', 'large', 'small', 'small', 'small', 'small', 'small', 'small', 'small', 'small', 'small']);
  await refuses(refusal as Promise<unknown>, ErrorCodes.BUDGET_EXHAUSTED, 'budget');
  assert.equal(w.net.sent.length, 11, 'the refused call sent nothing');
  assert.deepEqual(w.ledger.entries.at(-1)?.data['rejected'], [{ route: 'large', reason: 'budget' }, { route: 'small', reason: 'budget' }]);
  assert.deepEqual(w.usage()[2]?.['fallback'], [{ route: 'large', reason: 'budget' }]);
  const spent = await w.as((scope) => w.gateway.spent(scope));
  assert.deepEqual(spent.day, { key: '2026-12-24', tokens: 22_000, cost: '0.116' });
  // The next day begins empty, the month does not.
  w.time.clock.advance(86_400_000);
  assert.equal((await w.ask(long(1000))).route.modelRef, 'large');
  const later = await w.as((scope) => w.gateway.spent(scope));
  assert.deepEqual([later.day.cost, later.month.cost], ['0.04', '0.156']);
});

test('a monthly budget of tokens holds across days, for streams as well', async () => {
  const w = world({ ...limited({ monthly: { tokens: 5000 } }), answer: () => body(events(['Hi'])) });
  await w.read({ maxOutputTokens: 4000 });
  w.time.clock.advance(86_400_000);
  await w.read({ maxOutputTokens: 4000 });
  assert.equal((await w.as((scope) => w.gateway.spent(scope))).month.tokens, 30);
  await refuses(w.read({ messages: [{ role: 'user', content: 'x'.repeat(5000) }] }), ErrorCodes.BUDGET_EXHAUSTED);
});

test('calls at the same time cannot together spend more than the budget', async () => {
  const w = world({ ...limited({ daily: { tokens: 10_500 } }), answer: async () => { await settle(); return costly(); } });
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => w.ask(long(1000))));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 3);
  assert.equal((await w.as((scope) => w.gateway.spent(scope))).day.tokens, 6000);
});

test('two nodes on one store count together', async () => {
  const time = new ManualTime();
  const storage = new FakeStorage(time.clock);
  const books = [1, 2].map(() => createBudgetBook({ kv: storage.port.kv, clock: time.clock }));
  const scope = tenantScope(SHOP);
  const taken = await Promise.all(Array.from({ length: 24 }, (_, i) => books[i % 2]?.reserve(scope, { daily: { tokens: 100 } }, { tokens: 10, cost: '0.1' })));
  assert.equal(taken.filter(Boolean).length, 10);
  const [first] = taken.filter((one) => one !== undefined);
  await books[1]?.settle(scope, first as NonNullable<typeof first>, { tokens: 1, cost: '0.01' });
  assert.deepEqual((await books[0]?.spent(scope, { daily: { tokens: 100 } }))?.day, { key: '2026-12-24', tokens: 91, cost: '0.91' });
  assert.equal((await books[0]?.spent(tenantScope(HOTEL), 'unlimited'))?.day.tokens, 0);
});

test('a budget that cannot be read or written refuses the call; it does not go on without one', async () => {
  for (const failing of ['kv.get', 'kv.set']) {
    const w = world(limited({ daily: { tokens: 1_000_000 } }));
    w.storage.failing = (call) => call === `${failing}:model.budget`;
    await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'budget_unavailable');
    assert.equal(w.net.sent.length, 0);
  }
  const broken = world(limited({ daily: { tokens: 1_000_000 } }));
  broken.storage.kvRows.set(`${SHOP}|model.budget|spent`, { value: { day: { key: '2026-12-24', tokens: -5, cost: '0' } }, version: 1 });
  await refuses(broken.ask(), ErrorCodes.UNAVAILABLE, 'budget_unreadable');
});

test('a route without a price is not used where cost is limited', async () => {
  const routes = [{ id: 'free', provider: 'near', model: 'm', tier: 'large' }];
  const w = world({ config: configOf({ routes, tasks: { compose: ['large'] }, defaults: { allowedRoutes: '*', budgets: { daily: { cost: '5' } } } }) });
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'no_price');
  assert.equal(w.net.sent.length, 0);
});

test('what a failed attempt counts: nothing when the provider did no work, the reservation when it may have', async () => {
  const spentAfter = async (answer: () => Response): Promise<number> => {
    const w = world({ ...limited({ daily: { tokens: 1_000_000 } }), answer });
    await w.ask({ task: 'classify' }).catch(() => undefined);
    return (await w.as((scope) => w.gateway.spent(scope))).day.tokens;
  };
  assert.equal(await spentAfter(() => json({}, 429)), 0);
  assert.equal(await spentAfter(() => json({}, 400)), 0);
  assert.ok((await spentAfter(() => json({}, 504))) > 2048);
  assert.ok((await spentAfter(() => json({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] }))) > 2048, 'an answer without counts');
  // An answer that cannot be used was still paid for.
  assert.equal(await spentAfter(() => json({ choices: [{ message: { tool_calls: [{ function: { name: 'x', arguments: '{' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 7, completion_tokens: 3 } })), 10);
});

test('a stream the caller leaves keeps its reservation, is recorded, and ends the request', async () => {
  const w = world({ ...limited({ daily: { tokens: 1_000_000 } }) });
  const part = pushed();
  w.net.answer = () => part.response;
  await w.as(async (scope) => {
    const stream = w.gateway.model.stream(scope, { task: 'compose', messages: [{ role: 'user', content: 'Hello' }] })[Symbol.asyncIterator]();
    part.push(events(['Hi'], false));
    assert.deepEqual((await stream.next()).value, { kind: 'text_delta', text: 'Hi' });
    // It waits for the next part when the caller leaves.
    const waiting = stream.next().catch(() => undefined);
    await stream.return?.();
    await waiting;
  });
  await settle();
  assert.equal(part.state.cancelled, true);
  assert.equal(w.net.sent[0]?.init.signal.aborted, true);
  assert.equal(w.usage()[0]?.['outcome'], 'abandoned');
  assert.equal(w.usage()[0]?.['estimated'], true);
  assert.ok((await w.as((scope) => w.gateway.spent(scope))).day.tokens > 2048);
  assert.deepEqual(w.ledger.refusals(), []);
  assert.equal(w.time.pending, 0, 'no timer is left');
});

test('the usage ledger: what it holds, that it never fails an answer, and that it can be shortened', async () => {
  const w = world({ answer: costly });
  const response = await w.ask({ ...long(1000), trace: { turn: 'turn-1', session: '971501234567', 'bad key': 'x' } });
  assert.deepEqual(response.usage, { inputTokens: 1000, outputTokens: 1000, cost: { amount: 4, currency: 'USD' } });
  assert.deepEqual(w.usage(), [{
    task: 'compose', route: 'large', provider: 'near', model: 'large-model', outcome: 'served', inputTokens: 1000, outputTokens: 1000, estimated: false, cost: '0.04', currency: 'USD',
    latencyMs: 0, cached: false, fallbackDepth: 0, fallback: [], trace: { turn: 'turn-1' }, at: '2026-12-24T08:00:00.000Z',
  }]);
  w.storage.failing = (call) => call.startsWith('events.append') || call === 'kv.set:none';
  await w.ask();
  assert.equal(w.gateway.health().usageFailures, 1);
  w.storage.failing = undefined;
  w.time.clock.advance(86_400_000);
  await w.ask();
  await w.as(async (scope) => {
    assert.equal(await w.gateway.usage.purge(scope, '2026-12-25T00:00:00.000Z'), 1);
    assert.deepEqual((await w.gateway.usage.read(scope)).map((one) => one.sequence), [2]);
  });
});

test('a day begins where the tenant is', async () => {
  assert.equal(dayAt(Date.parse('2026-12-31T20:30:00Z'), 'Asia/Dubai'), '2027-01-01');
  assert.equal(dayAt(Date.parse('2026-12-31T20:30:00Z'), 'UTC'), '2026-12-31');
  const time = new ManualTime();
  time.clock.set(Date.parse('2026-12-31T20:30:00Z'));
  const w = world({ ...limited({ timeZone: 'Asia/Dubai', daily: { tokens: 1_000_000 } }), time });
  await w.ask();
  const { day, month } = await w.as((scope) => w.gateway.spent(scope));
  assert.deepEqual([day.key, month.key], ['2027-01-01', '2027-01']);
});

test('a budget belongs to one tenant', async () => {
  const w = world({ ...limited({ daily: { tokens: 5000 } }), answer: () => json(chat('Hi', { prompt_tokens: 2000, completion_tokens: 2000 })) });
  await w.ask(long(2000));
  await refuses(w.ask(long(2000)), ErrorCodes.BUDGET_EXHAUSTED);
  assert.equal((await w.ask(long(2000), tenantOf(HOTEL))).content, 'Hi');
});
