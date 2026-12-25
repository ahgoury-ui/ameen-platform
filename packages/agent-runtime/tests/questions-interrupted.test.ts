/**
 * A question can be answered only when the reply that showed it was the reply of a turn that ended
 * the ordinary way and gave its session back the ordinary way. Here the store fails at every single
 * write of every message of every flow that ends in a question, in three ways: it stays down, it
 * fails once, or it never answers and another node takes the session. After each, the customer
 * says "ok", presses Confirm without an id, presses every card they ever saw, and says "yes".
 * Nothing is carried out unless the last reply they received showed that very question.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TurnResponse } from '@ameen/kernel';
import { ACTIONS, harness, pressOn, type FailHow, type Harness, type HarnessOptions } from './harness.js';

interface Flow {
  readonly name: string;
  /** The messages, in their order. After the last one a write waits for the customer's yes. */
  readonly says: readonly string[];
  readonly options?: HarnessOptions;
}

const FLOWS: readonly Flow[] = [
  { name: 'a confirmation of the gateway', says: ['cancel order ab-1001'] },
  { name: 'a write the runtime shows', says: ['order note: leave it at the door'] },
  { name: 'a question for a value, then the confirmation', says: ['cancel my order', 'ab-1002'] },
  { name: 'a yes that brings up the next write', says: ['cancel order ab-1001 and order note: leave it at the door', 'yes'] },
  { name: 'a write the runtime shows and policy asks about too', says: ['order note: leave it at the door'], options: { asks: ['orders.note'] } },
];
const WRITES = ACTIONS.filter(({ access }) => access === 'write').map(({ id }) => id);
const LEASE = 120_001;
const NOT_TAKEN = /could not be taken in/;

const carriedOut = (h: Harness): number => WRITES.reduce((sum, id) => sum + (h.executed.get(id) ?? 0), 0);
const accepted = (h: Harness): number => h.confirmations.filter((one) => one.accepted).length;
const sentWrites = (h: Harness): number => h.requests.filter(({ actionId }) => WRITES.includes(actionId)).length;

/** How many writes to the store each message of a flow makes when nothing fails. */
async function writesOf(flow: Flow): Promise<number[]> {
  const h = harness(flow.options);
  const counts: number[] = [];
  for (const say of flow.says) {
    const before = h.storage.writes;
    await h.tell(say);
    counts.push(h.storage.writes - before);
  }
  return counts;
}

interface Run {
  readonly h: Harness;
  /** Every reply the customer received, in order. A message whose reply never came has none. */
  readonly replies: (TurnResponse | undefined)[];
  /** How many writes were carried out while the message was served whose turn broke. */
  readonly during: number;
}

/** The flow, with the store failing at one write of one message. The customer's later messages reach a node that works. */
async function interrupted(flow: Flow, at: number, write: number, how: FailHow): Promise<Run> {
  const h = harness(flow.options);
  const replies: (TurnResponse | undefined)[] = [];
  let node = h.runtime;
  let during = 0;
  for (const [index, say] of flow.says.entries()) {
    if (index !== at) {
      replies.push((await h.tell(say, {}, node)).response);
      continue;
    }
    h.storage.failHow = how;
    h.storage.failAt = h.storage.writes + write;
    const before = carriedOut(h);
    const telling = h.tell(say, {}, node).then(({ response }) => response, () => undefined);
    const reply = how !== 'hang' ? await telling : await Promise.race([telling, new Promise<undefined>((resolve) => {
      const look = (): void => (h.storage.hung > 0 ? resolve(undefined) : void setImmediate(look));
      look();
    })]);
    replies.push(reply);
    during = carriedOut(h) - before;
    h.storage.failAt = undefined;
    // The node that failed is gone, or slow: its lease runs out and another node serves the session.
    h.clock.advance(LEASE);
    node = h.node({ nodeId: `after-${index}` });
  }
  return { h, replies, during };
}

/**
 * Everything a customer can send that could be taken for a yes, one after the other. Each is held
 * against the reply the customer received last: only when that reply showed a question may the
 * message carry one write out, and a press that names no question never may.
 */
async function everyYes({ h, replies, during }: Run, where: string): Promise<number> {
  const node = h.node({ nodeId: 'last' });
  const cards = replies.filter((reply): reply is TurnResponse => reply?.ui.some((payload) => payload.actions?.some(({ kind }) => kind === 'confirm')) === true);
  const tokens = replies.flatMap((reply) => reply?.confirmation?.token ?? []);
  const sends: (readonly [string, Parameters<Harness['tell']>[0]])[] = [
    ['"ok"', 'ok'], ['a press without an id', { kind: 'ui_action', actionId: 'confirm' }],
    ...cards.map((reply) => ['a press on a card that was seen', pressOn(reply, 'confirm')] as const),
    ...tokens.map((token) => ['a token that was seen', { kind: 'confirmation', token, accepted: true }] as const),
    ['"yes"', 'yes'], ['"yes" once more', 'yes'],
  ];
  // A message that was not taken in is as if it had not been sent: its reply says so, and to send it again.
  let last = replies.findLast((reply) => reply !== undefined && !NOT_TAKEN.test(reply.text));
  const start = carriedOut(h);
  for (const [name, input] of sends) {
    const asked = last?.status === 'needs_confirmation';
    const [done, yeses, sent] = [carriedOut(h), accepted(h), sentWrites(h)];
    last = (await h.tell(input, {}, node)).response;
    assert.doesNotMatch(last.text, NOT_TAKEN, 'the store works again');
    const told = `${where}, then ${name}: ${last.text}`;
    // What the customer is told about the turn that broke holds: where it says that nothing changed, nothing had.
    if (/was not completed\. Nothing was changed/.test(last.text)) assert.equal(during, 0, told);
    if (asked && name !== 'a press without an id') {
      assert.ok(carriedOut(h) - done <= 1, told);
      continue;
    }
    assert.equal(carriedOut(h), done, `something was carried out that the last reply did not ask about: ${told}`);
    assert.equal(accepted(h), yeses, `a yes reached the gateway: ${told}`);
    assert.equal(sentWrites(h), sent, `a write was sent: ${told}`);
  }
  for (const id of WRITES) assert.ok((h.executed.get(id) ?? 0) <= 1, `${where}: ${id} was carried out twice`);
  return carriedOut(h) - start;
}

for (const flow of FLOWS) {
  test(`${flow.name}: the store fails at every write, and a yes is good only for a question the last reply showed`, async () => {
    const counts = await writesOf(flow);
    let broken = 0;
    for (const how of ['down', 'once', 'hang', 'after'] as const) {
      for (const [at, count] of counts.entries()) {
        for (let write = 1; write <= count; write += 1) {
          const run = await interrupted(flow, at, write, how);
          const where = `${how}, message ${at + 1}, write ${write} of ${count}`;
          const reply = run.replies[at];
          if (reply?.status !== 'needs_confirmation') broken += 1;
          if (reply !== undefined && /was not completed\. Nothing was changed/.test(reply.text)) assert.equal(run.during, 0, `${where}: ${reply.text}`);
          const done = await everyYes(run, where);
          // The turn that asks broke: whatever the customer sends afterwards, nothing is carried out.
          if (at === counts.length - 1 && reply?.status !== 'needs_confirmation' && flow.says.length === 1) assert.equal(done, 0, where);
        }
      }
    }
    assert.ok(broken >= counts.reduce((sum, count) => sum + count, 0), 'the turns broke');
    // And with a store that works, the same messages carry the write out: the rule above is not kept by doing nothing.
    const whole = await interrupted(flow, 0, 1_000_000, 'down');
    assert.equal(whole.replies.at(-1)?.status, 'needs_confirmation');
    assert.ok((await everyYes(whole, 'nothing fails')) >= 1, 'a yes to a question that was shown carries it out');
  });
}

test('after a turn that asks broke, the next reply shows nothing as open', async () => {
  for (const flow of FLOWS) {
    const counts = await writesOf(flow);
    const at = counts.length - 1;
    for (let write = 1; write <= (counts[at] as number); write += 1) {
      const run = await interrupted(flow, at, write, 'down');
      if (run.replies.at(-1)?.status === 'needs_confirmation' || flow.says.length > 1) continue;
      const next = await run.h.tell('hello', {}, run.h.node({ nodeId: 'next' }));
      const where = `${flow.name}, write ${write}: ${next.response.text}`;
      assert.notEqual(next.response.status, 'needs_confirmation', where);
      assert.equal(next.response.confirmation, undefined, where);
      assert.doesNotMatch(next.response.text, /Please confirm|Reply yes|Still waiting/, where);
      assert.deepEqual(next.response.ui.flatMap((payload) => payload.actions ?? []).filter(({ kind }) => kind === 'confirm'), [], where);
    }
  }
});

test('a node that is slow past its lease and finds its turn ended by another does not hand out the question it had ready', async () => {
  for (const flow of FLOWS.filter(({ says }) => says.length === 1)) {
    const h = harness(flow.options);
    const { kv } = h.storage;
    let other: Promise<unknown> | undefined;
    // Just before the slow node gives the session back, its lease runs out and another node serves the customer's next message.
    const set: typeof kv.set = async (scope, namespace, key, value, options) => {
      if (other === undefined && namespace === 'runtime.sessions' && (value as { active?: unknown }).active === undefined) {
        h.clock.advance(LEASE);
        other = h.tell('hello', {}, h.node({ nodeId: 'other' }));
        await other;
      }
      return kv.set(scope, namespace, key, value, options);
    };
    const slow = h.node({ nodeId: 'slow', storage: { ...h.storage, kv: { ...kv, set } } as never });
    const reply = (await h.tell(flow.says[0] as string, {}, slow)).response;
    assert.ok(other !== undefined, flow.name);
    assert.notEqual(reply.status, 'needs_confirmation', `${flow.name}: ${reply.text}`);
    assert.equal(reply.confirmation, undefined, flow.name);
    assert.deepEqual(reply.ui.flatMap((payload) => payload.actions ?? []).filter(({ kind }) => kind === 'confirm'), [], flow.name);
    assert.equal(await everyYes({ h, replies: [reply], during: 0 }, flow.name), 0);
  }
});
