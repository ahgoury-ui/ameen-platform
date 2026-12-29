/**
 * A turn is a record in the store. Whatever write of the store a node dies at, the turn is taken up
 * by another node or ended as failed, a write to the tenant's system happens at most once, and
 * what the customer is told is true.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import { RESUME_QUEUE, type ResumeJob } from '@ameen/agent-runtime';
import { dying, tell, worldOf, type World } from './runtime-helpers.js';

const TRANSFER = 'transfer 500 from my current account to Omar Sample';
const LEASE_MS = 120_000;
const words = (text: string): string[] => text.split(/[\s,]+/).sort();

function system() {
  const calls: string[] = [];
  const transport = async ({ url, method }: TransportRequest): Promise<TransportReply> => {
    const { pathname } = new URL(url);
    calls.push(`${method} ${pathname}`);
    const body = pathname.endsWith('/accounts') ? { currency: 'AED', accounts: [{ label: 'Everyday Current', account_number: '000000771234', available: 10 }] } : { status: 'done', reference: 'R-1' };
    return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
  };
  return { calls, transport, transfers: () => calls.filter((call) => call.startsWith('POST')).length };
}

async function connected(t: Parameters<typeof worldOf>[0]): Promise<{ world: World; bank: ReturnType<typeof system> }> {
  const bank = system();
  const world = await worldOf(t, { transport: bank.transport });
  await world.connectTemplate('bank');
  return { world, bank };
}

test('without a crash: the transfer is confirmed and sent to the system once', async (t) => {
  const { world, bank } = await connected(t);
  const asked = await tell(world, TRANSFER);
  assert.equal(asked.response.status, 'needs_confirmation', asked.response.text);
  assert.equal(bank.transfers(), 0);
  const done = await tell(world, 'yes');
  assert.equal(done.response.status, 'answered', done.response.text);
  assert.equal(bank.transfers(), 1);
  assert.match(done.response.text, /R-1/);
});

test('a node that dies at any write of a confirmed transfer: sent at most once, and the customer is told the truth', async (t) => {
  const seen = new Set<string>();
  for (let at = 1; at <= 40; at += 1) {
    const { world, bank } = await connected(t);
    assert.equal((await tell(world, TRANSFER)).response.status, 'needs_confirmation');
    const node = dying(world.storage, at);
    const first = await tell(world, 'yes', { idempotencyKey: 'message-2' }, world.node({ storage: node.storage, nodeId: 'dying' })).catch(() => undefined);
    if (!node.dead()) {
      // The turn has fewer writes than this: every earlier position was tried.
      assert.equal(first?.response.status, 'answered');
      assert.ok(at > 5, `only ${at - 1} writes were tried`);
      break;
    }
    // What the dying node still said, if anything, must hold too.
    if (first) assert.notEqual(first.response.status, 'answered', `at write ${at} the dying node said: ${first.response.text}`);
    if (first && bank.transfers() === 1) assert.doesNotMatch(first.response.text, /Nothing was changed/, `at write ${at}`);
    world.clock.advance(LEASE_MS + 1);
    // The channel delivers the message again, to a node that lives.
    const sentByTheDead = bank.transfers();
    const again = await tell(world, 'yes', { idempotencyKey: 'message-2' });
    const { status, text } = again.response;
    const sent = bank.transfers();
    // A turn that is taken up again finds out what happened. It never sends the transfer itself.
    if ((again.trace?.resumed ?? 0) > 0) assert.equal(sent, sentByTheDead, `at write ${at} the transfer was sent by the node that took the turn up`);
    assert.ok(sent <= 1, `at write ${at} the transfer was sent ${sent} times`);
    if (sent === 1) assert.ok((status === 'answered' && /R-1/.test(text)) || /not known whether/.test(text), `at write ${at}, sent once, the customer was told: ${text}`);
    else assert.ok(status !== 'answered' && !/R-1|Done/.test(text), `at write ${at}, never sent, the customer was told: ${text}`);
    if (sent === 0 && status === 'failed') assert.match(text, /interrupted|not known whether|still being worked on/);
    seen.add(`${sent}:${status}`);
    // And a third delivery gets the same answer and sends nothing.
    const third = await tell(world, 'yes', { idempotencyKey: 'message-2' });
    assert.equal(third.response.text, text);
    assert.equal(bank.transfers(), sent);
  }
  // Both ends were met: taken up after the system had the transfer, and ended before it had.
  assert.ok(seen.has('1:answered'), [...seen].join(' '));
  assert.ok([...seen].some((end) => end.startsWith('0:')), [...seen].join(' '));
});

test('a read that dies at any write is answered by the node that takes it up, with what a clean turn answers', async (t) => {
  const clean = await tell((await connected(t)).world, 'show all my account balances');
  assert.equal(clean.response.status, 'answered', clean.response.text);
  let resumed = 0;
  for (let at = 1; at <= 30; at += 1) {
    const { world } = await connected(t);
    const node = dying(world.storage, at);
    await tell(world, 'show all my account balances', { idempotencyKey: 'message-1' }, world.node({ storage: node.storage, nodeId: 'dying' })).catch(() => undefined);
    if (!node.dead()) break;
    world.clock.advance(LEASE_MS + 1);
    const again = await tell(world, 'show all my account balances', { idempotencyKey: 'message-1' });
    assert.equal(again.response.status, 'answered', `at write ${at}: ${again.response.text}`);
    // The gateway gives a recorded result with its fields in another order: the same values, said in another order.
    assert.deepEqual(words(again.response.text), words(clean.response.text), `at write ${at}`);
    resumed += again.trace && again.trace.resumed > 0 ? 1 : 0;
  }
  assert.ok(resumed > 0);
});

test('the job that was queued for a turn takes it up when its node is gone, and not before', async (t) => {
  const { world, bank } = await connected(t);
  await tell(world, TRANSFER);
  const node = dying(world.storage, 6, 'ofTheTurn');
  await tell(world, 'yes', {}, world.node({ storage: node.storage, nodeId: 'dying' })).catch(() => undefined);
  assert.ok(node.dead());
  const scope = world.scope('bank');
  const jobs = async () => world.as('bank', () => world.store.storage.jobs.lease(scope, RESUME_QUEUE, { workerId: 'worker', leaseMs: 1000, limit: 10 }));
  assert.deepEqual(await jobs(), [], 'the job is not due while the node may still live');
  world.clock.advance(LEASE_MS + 1);
  const due = (await jobs()).map(({ payload }) => payload as unknown as ResumeJob);
  // The job of the first turn finds it ended; the job of the second takes it up, once.
  const ends = [];
  for (const job of due) ends.push(await world.runtime.resume(scope, job));
  assert.deepEqual(ends.sort(), ['done', 'gone']);
  for (const job of due) assert.equal(await world.runtime.resume(scope, job), 'gone');
  assert.ok(bank.transfers() <= 1);
  // The session is free again: the next message is served.
  assert.equal((await tell(world, 'hello')).response.status, 'answered');
});

test('a turn that is taken up too often is ended as failed, in words that claim nothing', async (t) => {
  const { world } = await connected(t);
  // Three nodes die in a row, each after it had taken the turn.
  await tell(world, 'show all my account balances', { idempotencyKey: 'm' }, world.node({ storage: dying(world.storage, 6, 'ofTheTurn').storage, nodeId: 'a' })).catch(() => undefined);
  for (const id of ['b', 'c']) {
    world.clock.advance(LEASE_MS + 1);
    await tell(world, 'show all my account balances', { idempotencyKey: 'm' }, world.node({ storage: dying(world.storage, 4, 'ofTheTurn').storage, nodeId: id })).catch(() => undefined);
  }
  world.clock.advance(LEASE_MS + 1);
  const last = await tell(world, 'show all my account balances', { idempotencyKey: 'm' });
  assert.equal(last.response.status, 'failed');
  assert.match(last.response.text, /interrupted and was not completed\. Nothing was changed/);
  assert.equal(last.trace?.resumed, 3);
});

test('two messages of one session are served one after the other, and a second node waits for the first', async (t) => {
  const { world } = await connected(t);
  const patient = { wait: () => new Promise<void>((resolve) => setImmediate(resolve)), limits: { busyRetries: 5000 } };
  const other = world.node({ nodeId: 'other', ...patient });
  const [first, second] = await Promise.all([tell(world, 'transfer money', {}, world.node({ nodeId: 'one', ...patient })), tell(world, 'Omar Sample', {}, other)]);
  // Whichever came first, the other saw what it left: one asked for the receiver, the other answered or asked on.
  assert.deepEqual([first.response.status, second.response.status].sort(), ['needs_input', 'needs_input']);
  const asked = [first.trace?.routes[0]?.askedSlot, second.trace?.routes[0]?.askedSlot];
  assert.ok(asked.includes('beneficiary'), JSON.stringify(asked));
});

test('a message that is delivered twice is served once', async (t) => {
  const { world, bank } = await connected(t);
  await tell(world, TRANSFER, { idempotencyKey: 'a' });
  const [yes, again] = [await tell(world, 'yes', { idempotencyKey: 'b' }), await tell(world, 'yes', { idempotencyKey: 'b' })];
  assert.deepEqual(again.response, yes.response);
  assert.equal(bank.transfers(), 1);
});
