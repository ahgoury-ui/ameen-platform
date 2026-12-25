/**
 * A turn that is taken up again finds out and does not act. Wherever its node stopped: no write
 * and no yes is sent by the node that takes it up, a confirmation nobody saw is not left open,
 * and the customer hears what became of the turn with the next answer they get.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionOutcome, type JsonObject } from '@ameen/kernel';
import { audits, harness, type Harness, type HarnessOptions } from './harness.js';

const NOTE = 'order note: leave it at the door';
const CANCEL = 'cancel order ab-1001';
const LEASE = 120_001;
const scope = tenantScope('demo-shop');

interface Crashed {
  readonly h: Harness;
  /** What the gateway had been asked when the second node began. */
  readonly sentBefore: number;
  readonly yesBefore: number;
}

/** The customer says `before`, then `say`; the node's store stops at the nth write of that turn. `undefined` when the turn has fewer writes. */
async function crashAt(at: number, before: readonly string[], say: string, options: HarnessOptions = {}): Promise<Crashed | undefined> {
  const h = harness(options);
  for (const earlier of before) await h.tell(earlier);
  h.storage.failAt = h.storage.writes + at;
  await h.tell(say, { idempotencyKey: 'm-1' });
  const died = h.storage.writes >= (h.storage.failAt ?? 0);
  h.storage.failAt = undefined;
  if (!died) return undefined;
  h.clock.advance(LEASE);
  return { h, sentBefore: h.requests.length, yesBefore: h.confirmations.filter(({ accepted }) => accepted).length };
}

const yeses = (h: Harness): number => h.confirmations.filter(({ accepted }) => accepted).length;

/** The gateway dies together with the node: the step is on record as started, and the gateway never got the call. */
const neverArrives = (actionId: string): NonNullable<HarnessOptions['outcome']> => (request, run) => {
  if (request.actionId !== actionId) return run();
  throw new Error('the node stopped before the call left');
};

for (const [name, before, say, action] of [['a shown write and its yes', [NOTE], 'yes', 'orders.note'], ['a confirmation of the gateway and its yes', [CANCEL], 'yes', 'orders.cancel']] as const) {
  test(`${name}, with the node stopping at every write: carried out at most once, never by the node that takes the turn up, and told truly`, async () => {
    let points = 0;
    for (let at = 1; at <= 30; at += 1) {
      const crashed = await crashAt(at, before, say);
      if (!crashed) break;
      points += 1;
      const { h, sentBefore, yesBefore } = crashed;
      const doneBefore = h.executed.get(action) ?? 0;
      // The next message of the customer is another one: the turn is taken up for it, and its outcome comes first.
      const next = await h.tell('when are you open', {}, h.node({ nodeId: 'node-2' }));
      const where = `stopped at write ${at}`;
      assert.equal(h.requests.slice(sentBefore).filter(({ actionId }) => actionId === action).length, 0, `${where}: the write was sent on the way back`);
      assert.equal(yeses(h), yesBefore, `${where}: a yes was sent on the way back`);
      assert.equal(h.executed.get(action) ?? 0, doneBefore, `${where}: carried out by the node that took it up`);
      assert.ok(doneBefore <= 1, where);
      const { text } = next.response;
      assert.match(text, /Opening hours/, `${where}: the new message is answered: ${text}`);
      if (doneBefore === 1) assert.match(text, /^About your earlier message: [\s\S]*(Status: (saved|cancelled)|not known whether)/, `${where}: ${text}`);
      else if (/About your earlier message/.test(text)) assert.doesNotMatch(text, /Status: (saved|cancelled)/, `${where}: ${text}`);
      if (doneBefore === 1) assert.doesNotMatch(text, /Nothing was changed/, `${where}: ${text}`);
      // Told once: the message after that begins with nothing of it.
      assert.doesNotMatch((await h.tell('when are you open')).response.text, /earlier message/, where);
      // And nothing is left open that a late yes could set off.
      const late = await h.tell('yes');
      assert.equal(h.executed.get(action) ?? 0, doneBefore, `${where}: a late yes carried it out: ${late.response.text}`);
    }
    assert.ok(points >= 6, `only ${points} points were tried`);
  });
}

test('the node stops after the step was recorded as started and before the gateway got the call: the write is given up, and the customer hears that nothing changed', async () => {
  const h = harness({ outcome: neverArrives('orders.note') });
  await h.tell(NOTE);
  // The call fails and so does every write after it: the node is gone.
  const calls = h.requests.length;
  const original = h.storage.events.append.bind(h.storage.events);
  (h.storage.events as { append: unknown }).append = async (...all: Parameters<typeof original>) => {
    if (h.requests.length > calls) throw new Error('the store stopped');
    return original(...all);
  };
  await h.tell('yes', { idempotencyKey: 'm-1' });
  (h.storage.events as { append: unknown }).append = original;
  h.clock.advance(LEASE);
  const taken = await h.tell('yes', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
  assert.equal(h.requests.length, calls + 1, 'the request was made once, by the node that stopped, and never arrived');
  assert.deepEqual(h.lookups.length, 1, 'the gateway was asked what became of the key');
  assert.equal(h.executed.get('orders.note'), undefined);
  assert.match(taken.response.text, /interrupted and was not completed\. Nothing was changed/);
  assert.equal(taken.response.status, 'failed');
});

test('a yes that was started and never arrived: the confirmation is closed, so that it cannot take effect later, and nothing changed', async () => {
  // The store stops when the answer of the gateway is to be recorded; the gateway is made to say the question is still open.
  const lost = harness({ lookup: () => ({ state: 'awaiting_confirmation' }) });
  await lost.tell(CANCEL);
  const taken = await (async () => {
    lost.storage.failAt = lost.storage.writes + 6;
    await lost.tell('yes', { idempotencyKey: 'm-1' });
    lost.storage.failAt = undefined;
    lost.clock.advance(LEASE);
    return lost.tell('yes', { idempotencyKey: 'm-1' }, lost.node({ nodeId: 'node-2' }));
  })();
  // The first node's yes did reach this stand-in gateway; what matters is what the second node does when the gateway says the question is still open.
  assert.equal(lost.confirmations.filter(({ accepted }) => accepted).length, 1, 'no second yes');
  assert.equal(lost.confirmations.at(-1)?.accepted, false, 'the node that took the turn up closed the confirmation with a no');
  assert.doesNotMatch(taken.response.text, /could not be completed|Start the action again/);
});

test('an accepted confirmation whose outcome the gateway no longer has is told as not known, hours later too, and never as failed', async () => {
  for (const state of ['none', 'in_progress', 'received'] as const) {
    const h = harness({ lookup: () => ({ state }) });
    await h.tell(CANCEL);
    h.storage.failAt = h.storage.writes + 6;
    await h.tell('yes', { idempotencyKey: 'm-1' });
    h.storage.failAt = undefined;
    assert.equal(h.executed.get('orders.cancel'), 1);
    h.clock.advance(2 * 3_600_000);
    const taken = await h.tell('yes', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
    assert.equal(taken.response.error?.code, 'outcome_unknown', state);
    assert.match(taken.response.text, /It is not known whether this was carried out: Cancel an order\. Please check before you try again/, state);
    assert.doesNotMatch(taken.response.text, /Start the action again|could not be completed|Nothing was changed/, state);
    assert.equal(yeses(h), 1, state);
  }
  // With the gateway's record of the key, two hours later: what was done, with its receipt.
  const kept = harness();
  await kept.tell(CANCEL);
  kept.storage.failAt = kept.storage.writes + 6;
  await kept.tell('yes', { idempotencyKey: 'm-1' });
  kept.storage.failAt = undefined;
  kept.clock.advance(2 * 3_600_000);
  const taken = await kept.tell('yes', { idempotencyKey: 'm-1' }, kept.node({ nodeId: 'node-2' }));
  assert.equal(taken.response.status, 'answered');
  assert.match(taken.response.text, /Status: cancelled/);
  assert.equal(taken.response.receiptIds.length, 1);
  assert.deepEqual([yeses(kept), kept.executed.get('orders.cancel')], [1, 1]);
  // The redelivery got the answer: the next message does not begin with it once more.
  assert.doesNotMatch((await kept.tell('when are you open')).response.text, /earlier message/);
});

test('a confirmation the customer never saw is not answered by a message that was written before it was shown', async () => {
  // The node stops after the gateway asked for the confirmation and before the customer was shown it: before the answer was recorded (6), and after (7 and later).
  let closed = 0;
  for (const at of [6, 7, 8, 9]) {
    const crashed = await crashAt(at, [], CANCEL);
    if (!crashed) break;
    const { h } = crashed;
    assert.equal(h.requests.filter(({ actionId }) => actionId === 'orders.cancel').length, 1);
    // The customer, who saw nothing, types on. "ok" and "yes" must not carry anything out.
    for (const word of ['ok', 'yes']) {
      const told = await h.tell(word, {}, h.node({ nodeId: 'node-2' }));
      assert.equal(h.executed.get('orders.cancel'), undefined, `write ${at}, ${word}: ${told.response.text}`);
      assert.equal(yeses(h), 0);
    }
    closed += h.confirmations.filter(({ accepted }) => !accepted).length;
  }
  assert.ok(closed >= 1, 'where the turn that was taken up had the token, the confirmation nobody saw was closed at the gateway');
});

test('a newer no or cancel is never preceded by the older turn being carried out', async () => {
  for (const word of ['no', 'cancel', 'stop']) {
    const crashed = await crashAt(5, [NOTE], 'yes');
    assert.ok(crashed);
    const { h } = crashed;
    const told = await h.tell(word, {}, h.node({ nodeId: 'node-2' }));
    assert.equal(h.executed.get('orders.note'), undefined, `${word}: ${told.response.text}`);
    assert.equal(h.requests.length, 0);
    assert.match(told.response.text, /^About your earlier message: This request was interrupted and was not completed\. Nothing was changed/);
  }
});

test('a node that was only slow cannot begin a turn another node has given up for it', async () => {
  const h = harness();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const events = h.storage.events;
  const slowEvents = { ...events, append: async (...all: Parameters<typeof events.append>) => (await gate, events.append(...all)) };
  const slow = h.node({ nodeId: 'slow', storage: { kv: h.storage.kv, jobs: h.storage.jobs, events: slowEvents } as never, limits: { busyRetries: 1 } });
  // The slow node takes the session and stalls before the first record of its turn.
  const stalled = h.tell(NOTE.replace('door', 'gate'), {}, slow);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  h.clock.advance(LEASE);
  const other = await h.tell('when are you open');
  assert.match(other.response.text, /Opening hours/);
  const streams = h.storage.jobsQueued.map((job) => String(job['turnId']));
  const first = await h.storage.events.read(scope, `runtime.turn.${streams[0]}`);
  assert.deepEqual(first.map(({ type }) => type), ['turn.abandoned'], 'the record of the turn was closed before the session was given back');
  release?.();
  const late = await stalled;
  assert.notEqual(late.response.status, 'needs_confirmation', 'the slow node shows nothing: it lost the turn');
  assert.notEqual(late.response.status, 'answered');
  assert.equal((await h.storage.events.read(scope, `runtime.turn.${streams[0]}`)).length, 1, 'and wrote nothing');
  // Nothing of the lost turn is open: a yes carries nothing out.
  await h.tell('yes');
  assert.equal(h.requests.filter(({ actionId }) => actionId === 'orders.note').length, 0);
});

test('a turn that is ended after too many tries is written down as failed', async () => {
  const crashed = await crashAt(6, [NOTE], 'yes', { runtime: { limits: { maxResumes: 0 } } });
  assert.ok(crashed);
  const { h } = crashed;
  const taken = await h.tell('yes', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2', limits: { maxResumes: 0 } }));
  assert.equal(taken.response.status, 'failed');
  assert.match(taken.response.text, /not known whether everything was carried out/);
  const failed = audits(h, 'runtime.turn.failed').filter((entry) => (entry.data as JsonObject)['reason'] === 'resumes');
  assert.equal(failed.length, 1);
  assert.equal(h.lookups.length, 0);
});

test('a read is still asked again when its turn is taken up, and an unknown outcome of the first try is kept as unknown', async () => {
  const unknown: ActionOutcome = { status: 'failed', receiptId: 'r-1', error: { code: 'outcome_unknown', message: 'It is not known whether this was carried out. Check before you try again.', retryable: false } };
  const h = harness({ lookup: () => ({ state: 'settled', outcome: unknown }) });
  await h.tell(NOTE);
  h.storage.failAt = h.storage.writes + 6;
  await h.tell('yes', { idempotencyKey: 'm-1' });
  h.storage.failAt = undefined;
  h.clock.advance(LEASE);
  const taken = await h.tell('yes', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
  assert.equal(taken.response.error?.code, 'outcome_unknown');
  const read = await crashAt(6, [], 'where is order ab-1001');
  assert.ok(read);
  const again = await read.h.tell('where is order ab-1001', { idempotencyKey: 'm-1' }, read.h.node({ nodeId: 'node-2' }));
  assert.match(again.response.text, /Id: ab-1001/);
});
