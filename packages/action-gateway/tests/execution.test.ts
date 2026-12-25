/**
 * How an authorised action is carried out: one bounded attempt for a write, a bounded number for a
 * read that is safe to repeat, a circuit per tenant and connector, a size bound on the result, and
 * a receipt that says what happened.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, cryptoRegistry, type ActionBinding, type ActionOutcome, type JsonObject, type JsonValue } from '@ameen/kernel';
import { HOTEL, LOOKUP, LOOKUP_BINDING, REFUND, SHOP, bench, connected, reply, type Bench } from './fakes.js';

const code = (outcome: ActionOutcome): string => (outcome.status === 'failed' ? outcome.error.code : `not failed: ${outcome.status}`);
const receiptOf = (made: Bench, outcome: ActionOutcome): JsonObject => made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
const stageOf = (made: Bench, outcome: ActionOutcome): string => `${String(receiptOf(made, outcome)['stage'])}/${String(receiptOf(made, outcome)['outcome'])}/${String(receiptOf(made, outcome)['errorCode'])}`;
const mediumRefund = { ...REFUND, riskTier: 'medium' } as const;
const refundArgs = { actionId: REFUND.id, args: { orderId: 'o-1', total: '10.00' } };
const HOOK: ActionBinding = { actionId: LOOKUP.id, version: 'pack-1', source: 'pack', target: { kind: 'pack', ref: 'hook' }, argumentMapping: [], resultMapping: [], approval: { state: 'approved' }, secrets: {} };

test('a read that is safe to repeat is tried again after a failure that can pass, a bounded number of times', async () => {
  const made = await connected();
  made.system.instead = (_call, count) => (count < 3 ? reply(503, { error: 'busy' }) : undefined);
  const outcome = await made.request();
  assert.equal(outcome.status, 'executed');
  assert.equal(made.system.gets(), 3);
  assert.deepEqual(made.waits.filter((ms) => ms === 200 || ms === 400), [200, 400], 'it waits longer before each further try, on the injected timer');

  // It gives up after the bound.
  made.system.instead = () => reply(503, { error: 'busy' });
  const failed = await made.request();
  assert.equal(stageOf(made, failed), 'execution/failed/unavailable');
  assert.equal(made.system.gets(), 6);
  assert.equal((failed as Extract<ActionOutcome, { status: 'failed' }>).error.retryable, true);
});

test('a read that is not declared safe to repeat, and an answer that will not change, are not tried again', async () => {
  const made = await connected();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, idempotent: false });
  made.system.instead = () => reply(503, { error: 'busy' });
  assert.equal(code(await made.request()), 'unavailable');
  assert.equal(made.system.gets(), 1);

  made.packs.actions.set(LOOKUP.id, LOOKUP);
  for (const [status, expected] of [[404, 'not_found'], [409, 'conflict'], [400, 'validation_failed'], [401, 'credential_missing'], [429, 'rate_limited']] as const) {
    const before = made.system.gets();
    made.system.instead = () => reply(status, { error: 'no' });
    assert.equal(code(await made.request()), expected);
    assert.equal(made.system.gets() - before, status === 429 ? 3 : 1, String(status));
  }
});

test('a write is sent once, whatever happens, and a failed write is never offered for another try', async () => {
  const made = await connected();
  made.packs.actions.set(REFUND.id, mediumRefund);
  made.system.instead = () => reply(503, { error: 'busy' });

  // Nobody said whether it happened. The outcome says exactly that, and does not say "try again".
  const outcome = await made.request(refundArgs);
  assert.equal(stageOf(made, outcome), 'execution/failed/outcome_unknown');
  assert.equal(made.system.posts(), 1);
  const { error } = outcome as Extract<ActionOutcome, { status: 'failed' }>;
  assert.equal(error.retryable, false, 'it may have happened');
  assert.match(error.message, /not known/);
  const execution = receiptOf(made, outcome)['execution'] as JsonObject;
  assert.deepEqual([execution['kind'], execution['target']], ['connector', 'rest:orders/refundOrder'], 'the receipt says what was called');
  assert.equal(receiptOf(made, outcome)['resultHash'], undefined);
});

test('an action that takes too long is stopped: the call is aborted and the outcome is a timeout', async () => {
  const aborted: boolean[] = [];
  // The timer of the action fires at once; every other wait behaves as in the other tests.
  const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => (ms === 1500 || !signal ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));
  const made = await connected({ gateway: { wait } });
  made.packs.actions.set(REFUND.id, { ...mediumRefund, timeoutMs: 1500 });
  made.system.instead = (_call, _count, request) =>
    new Promise((_resolve, reject) => {
      const stop = (): void => (aborted.push(true), reject(new Error('socket closed')));
      if (request.signal.aborted) stop();
      else request.signal.addEventListener('abort', stop, { once: true });
    });

  // A write that was stopped may have arrived: what became of it is not known.
  const outcome = await made.request(refundArgs);
  assert.equal(stageOf(made, outcome), 'execution/failed/outcome_unknown');
  assert.deepEqual(aborted, [true], 'the request to the system was aborted, not left running');
  assert.equal(made.system.posts(), 1);

  // A read changes nothing, so for a read it is simply a timeout.
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, idempotent: false, timeoutMs: 1500 });
  assert.equal(stageOf(made, await made.request()), 'execution/failed/timeout');
  assert.deepEqual(aborted, [true, true]);
});

test('a write the system took is carried out, whatever came back with it; a redirect leaves it not known; neither counts against the system', async () => {
  const text = (status: number, body: string, headers: Record<string, string> = {}) => ({ status, headers, body: new TextEncoder().encode(body) });
  const made = await connected({ gateway: { limits: { breakerFailures: 2, breakerOpenMs: 30_000 } } });
  made.packs.actions.set(REFUND.id, mediumRefund);
  for (const [answer, reason] of [[text(201, 'OK'), 'result_not_json'], [text(200, ' '.repeat(300_000)), 'response_too_large'], [text(204, '<html>done</html>'), 'result_not_json']] as const) {
    made.system.instead = () => answer;
    const outcome = await made.request(refundArgs);
    assert.equal(stageOf(made, outcome), 'execution/executed/undefined', reason);
    assert.deepEqual((outcome as Extract<ActionOutcome, { status: 'executed' }>).result, { omitted: reason });
    assert.deepEqual(receiptOf(made, outcome)['resultHash'], JSON.parse(JSON.stringify(cryptoRegistry.hash('sha-256', canonicalJson({ omitted: reason })))));
  }
  for (const status of [301, 303, 307]) {
    made.system.instead = () => text(status, '', { location: 'https://elsewhere.example/refunds/1' });
    const outcome = await made.request(refundArgs);
    assert.equal(stageOf(made, outcome), 'execution/failed/outcome_unknown', String(status));
    assert.equal((outcome as Extract<ActionOutcome, { status: 'failed' }>).error.retryable, false);
  }
  assert.equal(made.system.posts(), 6, 'six answers in a row that could not be used, and the system was never left alone: it was there every time');
  assert.equal(made.resolved.includes('elsewhere.example'), false, 'the redirect was not followed');

  // What the system refused did not happen, and is said as it is.
  made.system.instead = () => text(422, '{"error":"no"}');
  assert.equal(stageOf(made, await made.request(refundArgs)), 'execution/failed/validation_failed');
  // For a read, an answer that cannot be used is a failure: there is nothing else to report.
  made.system.instead = () => text(200, 'OK');
  assert.equal(stageOf(made, await made.request()), 'execution/failed/unavailable');
});

test('no action runs longer than the upper bound, whatever it declares', async () => {
  const asked: number[] = [];
  const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => (asked.push(ms), !signal ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));
  const made = await connected({ gateway: { wait, limits: { maxTimeoutMs: 7000, defaultTimeoutMs: 3000 } } });
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, timeoutMs: 3_600_000 });
  await made.request();
  made.packs.actions.set(LOOKUP.id, LOOKUP);
  await made.request();
  assert.deepEqual(asked, [7000, 3000]);
});

test('a connector that keeps failing is left alone for a while, per tenant, and tried again with one call', async () => {
  const made = await connected({ gateway: { limits: { breakerFailures: 3, breakerOpenMs: 30_000, readRetries: 0 } } });
  await made.installConnector(undefined, HOTEL);
  await made.installBinding(LOOKUP_BINDING, HOTEL);
  made.system.instead = () => reply(404, { error: 'no' });
  for (let i = 0; i < 5; i += 1) await made.request();
  assert.equal(made.system.gets(), 5, 'a system that answers, even with a refusal, is there');

  made.system.instead = () => {
    throw new Error('connection refused');
  };
  for (let i = 0; i < 3; i += 1) assert.equal(code(await made.request()), 'unavailable');
  assert.equal(made.system.gets(), 8);

  // Open: refused at the binding stage, without a call.
  const refused = await made.request();
  assert.equal(stageOf(made, refused), 'binding/refused/unavailable');
  assert.equal(made.system.gets(), 8);
  // The other tenant's circuit for its own connector of the same name is its own.
  made.system.instead = undefined;
  assert.equal((await made.request({}, HOTEL)).status, 'executed');
  assert.equal(code(await made.request()), 'unavailable');
  assert.equal(made.system.gets(), 9);

  // After the pause one call tries; it fails, so the pause starts again.
  made.clock.advance(30_000);
  made.system.instead = () => reply(500, { error: 'still down' });
  assert.equal(stageOf(made, await made.request()), 'execution/failed/unavailable');
  assert.equal(stageOf(made, await made.request()), 'binding/refused/unavailable');
  assert.equal(made.system.gets(), 10);
  // The next trial succeeds and the circuit closes.
  made.clock.advance(30_000);
  made.system.instead = undefined;
  assert.equal((await made.request()).status, 'executed');
  assert.equal((await made.request()).status, 'executed');
  assert.equal(made.system.gets(), 12);
});

test('an answer that is larger than the bound is not read to the end and not returned', async () => {
  const made = await connected({ gateway: { limits: { maxResultBytes: 2000 } } });
  const seen: number[] = [];
  made.system.instead = (_call, _count, request) => (seen.push(request.maxResponseBytes), reply(200, { blob: 'x'.repeat(5000) }));
  const outcome = await made.request();
  assert.equal(stageOf(made, outcome), 'execution/failed/unavailable');
  assert.deepEqual(seen.slice(0, 1), [2000], 'the transport is told the bound');
});

test('a mapped result over the bound fails a read; a write that was carried out is reported as carried out, without its result', async () => {
  let writes = 0;
  const big = { rows: Array.from({ length: 200 }, (_item, index) => ({ index, text: 'x'.repeat(40) })) };
  const made = bench({ gateway: { limits: { maxResultBytes: 2000 }, hooks: { hook: async () => big, write: async () => ((writes += 1), big) } } });
  made.packs.actions.set(REFUND.id, mediumRefund);
  made.packs.defaults.set(LOOKUP.id, HOOK);
  made.packs.defaults.set(REFUND.id, { ...HOOK, actionId: REFUND.id, target: { kind: 'pack', ref: 'write' } });

  const read = await made.request();
  assert.equal(stageOf(made, read), 'execution/failed/unavailable');

  const write = await made.request(refundArgs);
  assert.equal(write.status, 'executed', 'saying "failed" would invite doing it again');
  assert.deepEqual((write as { result: JsonValue }).result, { omitted: 'result_too_large' });
  assert.equal(writes, 1);
});

test('the bound holds for what leaves, after masking: a digest is longer than a short value', async () => {
  let writes = 0;
  // Small before masking, well over the bound once every item has become a digest.
  const many = { items: Array.from({ length: 400 }, (_item, index) => index) };
  const made = bench({ gateway: { limits: { maxResultBytes: 4000 }, hooks: { hook: async () => many, write: async () => ((writes += 1), many) } } });
  assert.ok(Buffer.byteLength(JSON.stringify(many)) < 4000);
  const hashed = [{ path: '/items/*', strategy: 'hash' }] as const;
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: hashed });
  made.packs.actions.set(REFUND.id, { ...mediumRefund, resultMasking: hashed });
  made.packs.defaults.set(LOOKUP.id, HOOK);
  made.packs.defaults.set(REFUND.id, { ...HOOK, actionId: REFUND.id, target: { kind: 'pack', ref: 'write' } });

  const read = await made.request();
  assert.equal(stageOf(made, read), 'execution/failed/unavailable');
  const write = await made.request(refundArgs);
  assert.deepEqual([write.status, (write as { result?: JsonValue }).result, writes], ['executed', { omitted: 'result_too_large' }, 1]);
  for (const outcome of [read, write]) assert.ok(Buffer.byteLength(JSON.stringify(outcome)) < 4000, 'nothing over the bound left');

  // Within the bound after masking, it is returned.
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [{ path: '/items/*', strategy: 'drop' }] });
  assert.deepEqual(((await made.request()) as { result?: JsonValue }).result, { items: [] });

  // And for what was mapped, before masking: a result over the bound is not worked on, however little of it would be shown.
  const large = bench({ gateway: { limits: { maxResultBytes: 4000 }, hooks: { hook: async () => ({ rows: Array.from({ length: 200 }, () => 'x'.repeat(40)), ok: true }) } } });
  large.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [{ path: '/rows', strategy: 'drop' }] });
  large.packs.defaults.set(LOOKUP.id, HOOK);
  assert.equal(stageOf(large, await large.request()), 'execution/failed/unavailable');
});

test('the receipt of an execution names the digest of the mapped result before masking, and when it ran', async () => {
  const made = await connected();
  made.system.instead = () => (made.clock.advance(250), undefined);
  const outcome = await made.request();
  const receipt = receiptOf(made, outcome);
  const unmasked = { id: 'o-1', status: 'paid', total: '120.00', customer: { id: 'cust-7', email: 'pat.lee@customers.example', card: '4111111111111111', nationalId: '784-1987-1234567-1' }, lines: [{ sku: 'sku-1', note: 'gift for pat.lee@customers.example' }] };
  assert.deepEqual(receipt['resultHash'], cryptoRegistry.hash('sha-256', canonicalJson(unmasked)));
  const execution = receipt['execution'] as JsonObject;
  assert.deepEqual([execution['startedAt'], execution['finishedAt']], ['2026-12-24T08:00:00.000Z', '2026-12-24T08:00:00.250Z']);
  assert.deepEqual(receipt['timings'], { requestedAt: '2026-12-24T08:00:00.000Z', recordedAt: '2026-12-24T08:00:00.250Z', durationMs: 250 });
});

test('the result mapping decides what of an answer becomes the result', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, resultMapping: [{ to: '/order/number', from: '/id' }, { to: '/order/state', from: '/status' }, { to: '/summary', template: 'Order {{/id}} is {{/status}}' }, { to: '/source', value: 'order-system' }, { to: '/missing', from: '/nothing/here' }] });
  const outcome = await made.request();
  assert.deepEqual((outcome as { result: JsonValue }).result, { order: { number: 'o-1', state: 'paid' }, summary: 'Order o-1 is paid', source: 'order-system' });
});

test('a pack hook is given the checked arguments and is stopped like any other execution', async () => {
  const seen: JsonObject[] = [];
  const made = bench({ gateway: { hooks: { hook: async (_scope, input) => (seen.push({ args: input.args, params: input.params, customer: input.customer as unknown as JsonObject, key: input.idempotencyKey }), { ok: true }) } } });
  made.packs.defaults.set(LOOKUP.id, { ...HOOK, argumentMapping: [{ to: '/number', from: '/orderId' }] });
  const outcome = await made.request();
  assert.equal(outcome.status, 'executed');
  assert.deepEqual([seen[0]?.['args'], seen[0]?.['params'], seen[0]?.['customer']], [{ orderId: 'o-1', customerId: 'cust-7' }, { number: 'o-1' }, { id: 'cust-7', authLevel: 'authenticated' }]);
  assert.deepEqual((receiptOf(made, outcome)['execution'] as JsonObject)['target'], 'pack:hook');
  // What a hook throws is not told to the caller.
  const other = bench({ gateway: { hooks: { hook: async () => Promise.reject(new Error(`secret detail for ${SHOP}`)) } } });
  other.packs.defaults.set(LOOKUP.id, HOOK);
  const failed = await other.request();
  assert.equal(code(failed), 'internal');
  assert.equal(JSON.stringify([failed, other.ledger.receipts, other.storage.dump()]).includes('secret detail'), false);
});
