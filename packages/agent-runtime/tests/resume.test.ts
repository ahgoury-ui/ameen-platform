/** The record of a turn, and what a node that takes a turn up does with it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, tenantScope, type ActionOutcome, type EventLog } from '@ameen/kernel';
import { TurnDiverged, TurnLost, openJournal } from '../src/journal.js';
import { audits, harness, memoryStorage, type HarnessOptions } from './harness.js';

const scope = tenantScope('demo-shop');
const log = (): EventLog => memoryStorage(() => 0).events as unknown as EventLog;

test('a recorded step gives its recorded answer and does not run again; a step without an answer is known as interrupted', async () => {
  const events = log();
  const first = (await openJournal(events, scope, 'turn_a', { first: { request: {} } })).journal;
  let ran = 0;
  assert.equal(await first.step('read', async ({ key, interrupted }) => (ran += 1, `${key}:${interrupted}`)), 'turn_a:1:false');
  await assert.rejects(first.step('write', async () => { throw new Error('the node stopped'); }));
  const second = (await openJournal(events, scope, 'turn_a', { resume: 'node-2' })).journal;
  assert.equal(second.resumed, 1);
  assert.equal(await second.step('read', async () => (ran += 1, 'again')), 'turn_a:1:false');
  assert.equal(ran, 1);
  assert.equal(await second.step('write', async ({ key, interrupted }) => `${key}:${interrupted}`), 'turn_a:2:true');
  assert.deepEqual(second.steps(), [{ kind: 'read', answered: true }, { kind: 'write', answered: true }]);
});

test('a node that lost the turn cannot add to its record, and a record that does not fit the turn is refused', async () => {
  const events = log();
  const old = (await openJournal(events, scope, 'turn_b', { first: { request: {} } })).journal;
  await old.step('read', async () => 1);
  const taker = (await openJournal(events, scope, 'turn_b', { resume: 'node-2' })).journal;
  await assert.rejects(old.step('read', async () => 2), TurnLost);
  await assert.rejects(old.complete({}), TurnLost);
  await assert.rejects(taker.step('write', async () => 2), TurnDiverged);
  const fresh = (await openJournal(events, scope, 'turn_b', { resume: 'node-3' })).journal;
  assert.equal(await fresh.step('read', async () => 9), 1);
  await fresh.complete({ done: true });
  await assert.rejects(fresh.step('read', async () => 3), TurnLost);
  assert.deepEqual((await openJournal(events, scope, 'turn_b', 'read')).completed, { done: true });
});

test('steps that run together are one write before and one after, and are taken up together', async () => {
  const storage = memoryStorage(() => 0);
  const { journal } = await openJournal(storage.events as unknown as EventLog, scope, 'turn_c', { first: { request: {} } });
  const before = storage.writes;
  assert.deepEqual(await journal.stepAll('read', [async ({ key }) => key, async ({ key }) => key, async ({ key }) => key]), ['turn_c:1', 'turn_c:2', 'turn_c:3']);
  assert.equal(storage.writes - before, 2);
});

/**
 * A node whose store stops at a given write of a turn, and a second node that takes the turn up
 * after the lease ran out. `before` is what the customer said earlier in the session.
 */
async function interrupted(failAt: number, say: string, options: HarnessOptions = {}, before: readonly string[] = []) {
  const h = harness(options);
  for (const earlier of before) await h.tell(earlier);
  h.storage.failAt = h.storage.writes + failAt;
  const dead = await h.tell(say, { idempotencyKey: 'm-1' });
  h.storage.failAt = undefined;
  h.clock.advance(120_001);
  const sent = h.requests.length + h.confirmations.length;
  const taken = await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
  return { h, dead, taken , sentOnResume: h.requests.length + h.confirmations.length - sent };
}

const NOTE = ['order note: leave it at the door'] as const;

test('a write that the system took before the node stopped is not sent again: the gateway is asked what became of its key', async () => {
  // Writes of the turn: the key, the session, the job, the record, the step started, the step answered (here the store stops).
  const { h, dead, taken } = await interrupted(6, 'yes', {}, NOTE);
  assert.equal(h.executed.get('orders.note'), 1);
  assert.equal(dead.response.status, 'failed');
  assert.match(dead.response.text, /not known whether everything was carried out/, 'the node whose store stopped cannot say that nothing changed');
  assert.deepEqual(taken.response.status, 'answered');
  assert.match(taken.response.text, /Status: saved/);
  assert.equal(taken.trace?.resumed, 1);
  const keys = h.requests.filter(({ actionId }) => actionId === 'orders.note').map(({ idempotencyKey }) => idempotencyKey);
  assert.equal(keys.length, 1, 'the write is sent once, by the first try');
  assert.match(keys[0] ?? '', /^turn:turn_[a-z0-9]+:\d+$/);
  assert.deepEqual(h.lookups, keys, 'the node that took the turn up asked about that key and sent nothing');
});

test('a write of which the gateway cannot say what became is told as not known, and never sent again', async () => {
  const { h, taken } = await interrupted(6, 'yes', { lookup: () => ({ state: 'in_progress' }) }, NOTE);
  assert.equal(taken.response.status, 'failed');
  assert.equal(taken.response.error?.code, 'outcome_unknown');
  assert.match(taken.response.text, /It is not known whether this was carried out: Add a note/);
  assert.equal(h.requests.length, 1);
});

test('a write that was never started is not started by the node that takes the turn up', async () => {
  // The store stops when the step is to be recorded as started: the gateway was never asked.
  const { h, dead, taken } = await interrupted(5, 'yes', {}, NOTE);
  assert.match(dead.response.text, /Nothing was changed/);
  assert.equal(taken.response.status, 'failed');
  assert.match(taken.response.text, /interrupted and was not completed\. Nothing was changed/);
  assert.equal(h.executed.get('orders.note'), undefined);
  assert.equal(h.requests.length, 0);
  assert.equal(h.lookups.length, 0, 'a step that was never started needs no question');
});

test('a read that was interrupted is asked again, under another key when the first is still taken', async () => {
  const conflict: ActionOutcome = { status: 'failed', receiptId: 'r', error: { code: 'conflict', message: 'x', retryable: false } };
  const { h, taken } = await interrupted(6, 'where is order ab-1001', { replay: () => conflict });
  assert.equal(taken.response.status, 'answered');
  const keys = h.requests.map(({ idempotencyKey }) => idempotencyKey);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1]);
  assert.match(keys[2] ?? '', /:again1$/);
});

test('what a turn read is not kept past its end: its record holds how it was handled and nothing else', async () => {
  const h = harness();
  const told = await h.tell('where is order ab-1001');
  const events = await h.storage.events.read(tenantScope(h.tenant.id), `runtime.turn.${told.response.turnId}`);
  assert.deepEqual(events.map(({ type }) => type), ['turn.completed']);
  assert.equal(JSON.stringify(events).includes('ab-1001'), false);
  assert.equal(JSON.stringify(events).includes('250.5'), false);
  assert.equal(JSON.stringify(h.ledger).includes('ab-1001'), false);
  assert.equal(audits(h, 'runtime.turn.completed').length, 1);
  assert.deepEqual(h.storage.jobsQueued.map((job) => job['turnId']), [told.response.turnId]);
});

test('a message sent again just when its turn ends gets that answer, and is not run as a second turn', async () => {
  let answer = (): void => undefined;
  let asked = (): void => undefined;
  const [answered, reached] = [new Promise<void>((resolve) => (answer = resolve)), new Promise<void>((resolve) => (asked = resolve))];
  const h = harness({ outcome: async (_request, first) => (asked(), await answered, first()) });
  const say = 'where is order ab-1001';
  const running = h.tell(say, { idempotencyKey: 'm-1' });
  await reached;
  // The second delivery looks for the last time while the turn still runs. The turn ends, and its record is cut down, before it looks at the record.
  const second = await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2', limits: { busyRetries: 0 }, wait: async () => (answer(), void (await running)) }));
  const first = await running;
  assert.equal(first.response.status, 'answered');
  assert.equal(second.response.turnId, first.response.turnId);
  assert.equal(second.response.text, first.response.text);
  assert.equal(h.requests.length, 1, 'nothing is done a second time');
});

test('a delivery that was too slow to begin does not run after a later delivery of the same message did', async () => {
  let answer = (): void => undefined;
  let asked = (): void => undefined;
  const [answered, reached] = [new Promise<void>((resolve) => (answer = resolve)), new Promise<void>((resolve) => (asked = resolve))];
  const h = harness({ outcome: async (_request, first) => (asked(), await answered, first()) });
  const before = h.tell('where is order ab-1001');
  await reached;
  // The first delivery has its key and waits for the session. While it waits the turn before it ends, and the second delivery is served whole.
  const say = 'where is order ab-1002';
  const later: Awaited<ReturnType<typeof h.tell>>[] = [];
  const slow = h.node({ nodeId: 'node-2', wait: async () => {
    if (later.length > 0) return;
    answer();
    await before;
    later.push(await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-3', limits: { busyRetries: 0 }, wait: async () => undefined })));
  } });
  const first = await h.tell(say, { idempotencyKey: 'm-1' }, slow);
  assert.equal(later[0]?.response.status, 'answered');
  assert.equal(h.requests.length, 2, 'one for the turn before, one for this message');
  assert.equal(first.response.status, 'failed');
  assert.deepEqual([first.response.error?.code, first.response.error?.retryable], ['unavailable', true], 'nothing is on record for it: asking again helps');
  // Sent again it gets the one answer, and the session is free at once: the slow delivery gave it back.
  assert.equal((await h.tell(say, { idempotencyKey: 'm-1' })).response.turnId, later[0]?.response.turnId);
  assert.equal((await h.tell('where is order ab-1003', {}, h.node({ nodeId: 'node-4', limits: { busyRetries: 0 } }))).response.status, 'answered');
  assert.equal(h.requests.length, 3);
});

test('a key is taken over also when the delivery that closed the slow one stopped before it had the key', async () => {
  const h = harness();
  const say = 'where is order ab-1001';
  // The first delivery stops after its key; the second after it closed the record of the first.
  h.storage.failAt = h.storage.writes + 2;
  assert.equal((await h.tell(say, { idempotencyKey: 'm-1' })).response.status, 'failed');
  h.storage.failAt = h.storage.writes + 2;
  const quick = { limits: { busyRetries: 0 }, wait: async () => undefined };
  assert.equal((await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2', ...quick }))).response.status, 'failed');
  h.storage.failAt = undefined;
  assert.equal((await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-3', ...quick }))).response.status, 'answered');
  assert.equal(h.requests.length, 1);
});

test('a failed answer that is on record does not say that the same message again would help', async () => {
  let down = true;
  const h = harness({ outcome: (_request, first) => {
    if (down) throw new PlatformError(ErrorCodes.UNAVAILABLE);
    return first();
  } });
  const say = 'where is order ab-1001';
  const told = [(await h.tell(say, { idempotencyKey: 'm-1' })).response];
  down = false;
  told.push((await h.tell(say, { idempotencyKey: 'm-1' })).response);
  assert.deepEqual(told.map(({ status, error }) => [status, error?.code, error?.retryable]), [['failed', 'unavailable', false], ['failed', 'unavailable', false]]);
  assert.equal(told[0]?.turnId, told[1]?.turnId);
  // Asked as a new message it is served.
  assert.equal((await h.tell(say, { idempotencyKey: 'm-2' })).response.status, 'answered');
});
