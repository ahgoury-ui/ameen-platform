/** The record of a turn, and what a node that takes a turn up does with it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionOutcome, type EventLog } from '@ameen/kernel';
import { TurnDiverged, TurnLost, openJournal } from '../src/journal.js';
import { audits, harness, memoryStorage } from './harness.js';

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

/** A node whose store stops at a given write, and a second node that takes its turn up after the lease ran out. */
async function interrupted(failAt: number, say: string, replay?: () => ActionOutcome) {
  const h = harness(replay ? { replay } : {});
  h.storage.failAt = h.storage.writes + failAt;
  const dead = await h.tell(say, { idempotencyKey: 'm-1' });
  h.storage.failAt = undefined;
  h.clock.advance(120_001);
  const taken = await h.tell(say, { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
  return { h, dead, taken };
}

test('a write that the system took before the node stopped is not sent again: the same key gets the first outcome', async () => {
  // Writes of the turn: the key, the session, the job, the record, the step started, the step answered (here the store stops).
  const { h, dead, taken } = await interrupted(6, 'order note: leave it at the door');
  assert.equal(h.executed.get('orders.note'), 1);
  assert.equal(dead.response.status, 'failed');
  assert.match(dead.response.text, /not known whether everything was carried out/, 'the node whose store stopped cannot say that nothing changed');
  assert.deepEqual(taken.response.status, 'answered');
  assert.match(taken.response.text, /Status: saved/);
  assert.equal(taken.trace?.resumed, 1);
  const keys = h.requests.filter(({ actionId }) => actionId === 'orders.note').map(({ idempotencyKey }) => idempotencyKey);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1], 'the key is made of the turn and the step, and is the same when the turn is taken up');
  assert.match(keys[0] ?? '', /^turn:turn_[a-z0-9]+:\d+$/);
});

test('a write whose outcome the gateway cannot give again is told as not known, and never sent under another key', async () => {
  const conflict: ActionOutcome = { status: 'failed', receiptId: 'r', error: { code: 'conflict', message: 'The item changed or already exists. Reload and try again.', retryable: false } };
  // The first try reaches the system and its node stops; asked again, the gateway only knows that the key is taken.
  const { h, taken } = await interrupted(6, 'order note: leave it at the door', () => conflict);
  assert.equal(taken.response.status, 'failed');
  assert.equal(taken.response.error?.code, 'outcome_unknown');
  assert.match(taken.response.text, /It is not known whether this was carried out: Add a note/);
  assert.equal(new Set(h.requests.map(({ idempotencyKey }) => idempotencyKey)).size, 1);
});

test('a write that was never started is not started by the node that takes the turn up', async () => {
  // The store stops when the step is to be recorded as started: the gateway was never asked.
  const { h, dead, taken } = await interrupted(5, 'order note: leave it at the door');
  assert.match(dead.response.text, /Nothing was changed/);
  assert.equal(taken.response.status, 'failed');
  assert.match(taken.response.text, /interrupted and was not completed\. Nothing was changed/);
  assert.equal(h.executed.get('orders.note'), undefined);
  assert.equal(h.requests.length, 0);
});

test('a read that was interrupted is asked again, under another key when the first is still taken', async () => {
  const conflict: ActionOutcome = { status: 'failed', receiptId: 'r', error: { code: 'conflict', message: 'x', retryable: false } };
  const { h, taken } = await interrupted(6, 'where is order ab-1001', () => conflict);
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
