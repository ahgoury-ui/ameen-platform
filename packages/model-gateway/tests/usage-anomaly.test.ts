/** What a provider says about its own use is believed only within what the call can have used, and nothing it says can break a tenant's budget. */
import { ErrorCodes, SecretValue, tenantScope } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBudgetBook } from '../src/budget.js';
import { FakeStorage, ManualTime, SHOP, body, chat, configOf, events, json, refuses, world, type World } from './fakes.js';

const HUGE = Number.MAX_SAFE_INTEGER;
const spent = (w: World) => w.as((scope) => w.gateway.spent(scope));
/** A full answer of each family with these counts. */
const FAMILIES: Record<string, (input: unknown, output: unknown) => unknown> = {
  'openai-compatible': (prompt_tokens, completion_tokens) => ({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }], usage: { prompt_tokens, completion_tokens } }),
  'azure-openai': (prompt_tokens, completion_tokens) => ({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }], usage: { prompt_tokens, completion_tokens } }),
  anthropic: (input_tokens, output_tokens) => ({ content: [{ type: 'text', text: 'Hi' }], stop_reason: 'end_turn', usage: { input_tokens, output_tokens } }),
  google: (promptTokenCount, candidatesTokenCount) => ({ candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount, candidatesTokenCount } }),
};
const onlyFrom = (kind: string): ReturnType<typeof configOf> =>
  configOf({
    providers: { one: { kind, endpoint: 'https://one.example', credentialRef: 'none', ...(kind === 'azure-openai' || kind === 'anthropic' ? { apiVersion: '2026-10-21' } : {}) } },
    routes: [{ id: 'one', provider: 'one', model: 'm', tier: 'large', price: { input: '1', output: '3' } }], tasks: { compose: ['large'] },
  });

for (const [kind, answerOf] of Object.entries(FAMILIES)) {
  test(`${kind}: a count that is too large, or no count at all, is replaced by the most the call can have used`, async () => {
    const cases: [input: unknown, output: unknown, anomaly: string | undefined][] = [
      [HUGE, HUGE, 'over_bound'], [3, 900_000_000, 'over_bound'], [900_000_000, 3, 'over_bound'],
      [-5, 3, 'malformed'], [5, -3, 'malformed'], [1.5, 3, 'malformed'], ['5', 3, 'malformed'], [5, '3', 'malformed'], [undefined, 3, 'malformed'], [5, undefined, 'malformed'], [1e300, 3, 'malformed'],
      [undefined, undefined, undefined], [5, 3, undefined],
    ];
    for (const [input, output, anomaly] of cases) {
      const w = world({ config: onlyFrom(kind), answer: () => json(answerOf(input, output)) });
      const { usage } = await w.ask();
      const label = `${kind} ${String(input)} ${String(output)}`;
      assert.ok(usage.inputTokens < 1000 && usage.outputTokens <= 2048, label);
      assert.equal(w.usage()[0]?.['anomaly'], anomaly, label);
      assert.deepEqual(w.ledger.entries.filter((entry) => entry.type === 'model.usage_anomaly').map((entry) => entry.data['anomaly']), anomaly ? [anomaly] : [], label);
      const { day } = await spent(w);
      assert.equal(day.tokens, usage.inputTokens + usage.outputTokens, label);
      if (input !== 5 || output !== 3) assert.ok(day.tokens >= 187, label);
      await w.ask();
    }
  });
}

test('a lie in a stream counts no more, and a budget outlives it', async () => {
  const text = (usage: unknown): string => `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }], usage })}\n\ndata: [DONE]\n\n`;
  const w = world({ config: configOf({ defaults: { allowedRoutes: '*', budgets: { monthly: { tokens: 10_000 } } } }), answer: () => body(text({ prompt_tokens: HUGE, completion_tokens: HUGE })) });
  for (let i = 0; i < 4; i += 1) await w.read();
  assert.ok((await spent(w)).month.tokens <= 10_000);
  await refuses(w.read(), ErrorCodes.BUDGET_EXHAUSTED);
});

test('no sum can become a record that cannot be read back', async () => {
  const time = new ManualTime();
  const storage = new FakeStorage(time.clock);
  const book = createBudgetBook({ kv: storage.port.kv, clock: time.clock });
  const scope = tenantScope(SHOP);
  for (let i = 0; i < 3; i += 1) {
    const taken = await book.reserve(scope, 'unlimited', { tokens: HUGE, cost: '9'.repeat(18) });
    await book.settle(scope, taken as NonNullable<typeof taken>, { tokens: HUGE, cost: '9'.repeat(18) });
  }
  assert.equal((await book.spent(scope, 'unlimited')).day.tokens, HUGE);
  assert.equal(await book.reserve(scope, { daily: { tokens: 5 } }, { tokens: 1, cost: '0' }), undefined);
});

test('a damaged record refuses calls while its period lasts, and not a day longer', async () => {
  const w = world();
  const damaged = { tokens: 18014398509481982, cost: 'x' };
  const set = (day: string, month: string): void => void w.storage.kvRows.set(`${SHOP}|model.budget|spent`, { value: { day: { key: day, ...damaged }, month: { key: month, ...damaged } }, version: 3 });
  set('2026-12-24', '2026-12');
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'budget_unreadable');
  set('2026-12-23', '2026-12');
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'budget_unreadable');
  w.storage.kvRows.set(`${SHOP}|model.budget|spent`, { value: { day: { key: 7 }, month: null }, version: 3 });
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'budget_unreadable');
  set('2026-12-23', '2026-11');
  await w.ask();
  assert.equal((await spent(w)).day.tokens, 15);
});

const refusedConnection = (code: string, wrapped = false): Error => {
  const cause = Object.assign(new Error('connect'), { code });
  return new TypeError('fetch failed', { cause: wrapped ? new AggregateError([cause, cause]) : cause });
};

test('nothing is counted when nothing was sent, and everything when that is not known', async () => {
  const after = async (error: Error): Promise<number> => {
    const w = world({ answer: () => { throw error; } });
    await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'network_failure');
    return (await spent(w)).day.tokens;
  };
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED']) assert.equal(await after(refusedConnection(code)), 0, code);
  assert.equal(await after(refusedConnection('ECONNREFUSED', true)), 0);
  for (const error of [refusedConnection('ECONNRESET'), refusedConnection('UND_ERR_SOCKET'), new TypeError('fetch failed'), new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('a'), { code: 'ECONNREFUSED' }), new Error('b')]) })]) assert.ok((await after(error)) > 2048);
});

test('an outage does not use up the budget, nor does a caller that gives up before anything was sent', async () => {
  const w = world({ config: configOf({ limits: { attempts: 2 }, defaults: { allowedRoutes: '*', budgets: { daily: { tokens: 20_000 } } } }), answer: () => { throw refusedConnection('ECONNREFUSED'); } });
  for (let i = 0; i < 6; i += 1) await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'network_failure');
  w.net.answer = () => json(chat('back'));
  assert.equal((await w.ask()).content, 'back');
  const gone = world();
  await refuses(gone.ask({ signal: AbortSignal.abort() }), ErrorCodes.TIMEOUT, 'aborted');
  assert.equal(gone.net.sent.length, 0);
  assert.equal((await spent(gone)).day.tokens, 0);
  // Given up while the credential is read: the provider has not heard of the call either.
  const stop = new AbortController();
  const early = world({ secrets: { resolve: async () => { stop.abort(); throw new Error('late'); } } as never });
  await refuses(early.ask({ signal: stop.signal }), ErrorCodes.TIMEOUT, 'aborted');
  assert.equal((await spent(early)).day.tokens, 0);
  // The credential came, and the caller had gone meanwhile.
  const late = new AbortController();
  const ready = world({ secrets: { resolve: async () => { late.abort(); return new SecretValue('k'); } } as never });
  await refuses(ready.ask({ signal: late.signal }), ErrorCodes.TIMEOUT, 'aborted');
  assert.equal(ready.net.sent.length, 0);
  assert.equal((await spent(ready)).day.tokens, 0);
});

test('a caller that gives up between two parts of a stream keeps the reservation: the provider was at work', async () => {
  const w = world({ answer: () => body(events(['Hi', ' there'])) });
  const stop = new AbortController();
  await w.as(async (scope) => {
    const stream = w.gateway.model.stream(scope, { task: 'compose', messages: [{ role: 'user', content: 'Hello' }], signal: stop.signal })[Symbol.asyncIterator]();
    await stream.next();
    stop.abort();
    await refuses(stream.next(), ErrorCodes.TIMEOUT, 'aborted');
  });
  assert.ok((await spent(w)).day.tokens > 2048);
});

test('once a provider answered, the request was sent, whatever breaks while its answer is read', async () => {
  const broken = new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(refusedConnection('ENOTFOUND')) });
  const w = world({ answer: () => new Response(broken) });
  await refuses(w.ask({ task: 'classify' }), ErrorCodes.UNAVAILABLE, 'network_failure');
  assert.ok((await spent(w)).day.tokens > 2048);
});

test('cached tokens are never more than the input they are part of', async () => {
  const price = { input: '10', output: '0', cachedInput: '1' };
  const routes = [{ id: 'one', provider: 'near', model: 'm', tier: 'large', price }];
  const usage = { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 5000 } };
  const w = world({ config: configOf({ routes, tasks: { compose: ['large'] } }), answer: () => json({ ...chat('Hi'), usage }) });
  assert.equal((await w.ask()).usage.cachedInputTokens, 100);
  assert.deepEqual([w.usage()[0]?.['anomaly'], w.usage()[0]?.['cost']], ['over_bound', '0.0001']);
});

test('embeddings have no output to count, and that is no anomaly', async () => {
  const w = world({ answer: () => json({ data: [{ index: 0, embedding: [1] }], usage: { prompt_tokens: 4, total_tokens: 4 } }) });
  const { usage } = await w.as((scope) => w.gateway.model.embed(scope, { texts: ['word'] }));
  assert.deepEqual([usage.inputTokens, usage.outputTokens, w.usage()[0]?.['anomaly']], [4, 0, undefined]);
});
