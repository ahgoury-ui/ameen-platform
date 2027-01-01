/**
 * What a call counts to. The clock stands still but for what the test lets pass, so every second is
 * accounted for: the time between our words and what the caller brings back, once, whoever stops,
 * asks twice or never says that the call is over. A store that fails at a write:
 * packages/server/tests/call-time.test.ts. Decision 0127.
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Figures } from '@ameen/trust';
import { QUEUES } from './admin-helpers.js';
import { NOON, SHOP, callWorld, said, type CallOptions, type CallWorld } from './call-kit.js';
import { checked, givePlan, monthOf, planWith } from './usage-kit.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const heldWorld = (t: TestContext, options: CallOptions = {}): Promise<CallWorld> => callWorld(t, { held: NOON, ...options });
const entries = async (world: CallWorld): Promise<unknown[]> => (await world.ledger(SHOP, 'call.time.used')).map(({ data }) => [data['from'], data['ms']]);
/** What anybody counts from the exported ledger. */
async function counted(world: CallWorld): Promise<Figures> {
  const check = await checked(world);
  assert.equal(check.ok, true, JSON.stringify([check.wrong, check.ledger.findings]));
  return check.open[monthOf(NOON)] as Figures;
}
const eventOf = (id: string, more: object = {}): string => JSON.stringify({ status: 'completed', conversation_uuid: id, ...more });

test('the time of a caller counts from their agreement to the end of the call: not the notice, not our own work, and nothing twice', async (t) => {
  let slow = 0;
  let world: CallWorld | undefined;
  world = await heldWorld(t, { wrapStore: (store) => {
    const { events } = store.storage;
    return { ...store, storage: { ...store.storage, events: { append: async (...args) => {
      // Our work on one answer takes so long.
      const [ms] = [slow];
      if (String(args[1]).startsWith('runtime.turn.') && ms > 0) await ((slow = 0), world?.later(ms));
      return events.append(...args);
    }, read: events.read.bind(events), bounds: events.bounds.bind(events), trim: events.trim.bind(events), subscribe: events.subscribe.bind(events) } as typeof events } };
  } });
  const call = world.simulator.call();
  await call.dial();
  await world.later(40 * SECOND);
  await call.press('1');
  assert.deepEqual(await entries(world), [], 'nobody had agreed to anything until now');
  await world.later(20 * SECOND);
  slow = 8 * SECOND;
  await call.say('hello');
  assert.equal(slow, 0);
  assert.deepEqual(await entries(world), [[0, 20 * SECOND]]);
  // The answer did not arrive, and the provider asks once more.
  await call.again();
  await world.later(10 * SECOND);
  await call.press('*');
  await world.later(5 * SECOND);
  await call.hangUp();
  for (let again = 0; again < 2; again += 1) await world.simulator.bring({ path: '/v1/calls/event', body: eventOf(call.id) });
  assert.deepEqual(await entries(world), [[0, 20 * SECOND], [20 * SECOND, 30 * SECOND], [30 * SECOND, 35 * SECOND]]);
  const { callMs, turns, conversations, messages, heardMs, spokenMs } = await counted(world);
  assert.deepEqual({ callMs, turns, conversations, messages, heardMs, spokenMs }, { callMs: 35 * SECOND, turns: 1, conversations: 1, messages: { call: 1 }, heardMs: 0, spokenMs: 0 }, 'keys, the notice and what is said again are no turns');
  const { figures } = await world.ok(SHOP, 'demo-business', '/plan');
  assert.equal(figures.callMinutes, 1);
  assert.doesNotMatch(JSON.stringify(await world.ledger(SHOP, 'call.time.used')), new RegExp(`${call.id}|9715`), 'a call is named by a digest');
});

test('a call of which nobody says that it ended counts up to the last thing the caller did, and never by what the provider says of its length', async (t) => {
  const world = await heldWorld(t);
  const [lost, long] = [await world.open(), await world.open()];
  await world.later(20 * SECOND);
  await lost.say('hello');
  await long.say('hello');
  // The news comes, but late: no step lasts longer than five minutes.
  await world.later(40 * MINUTE);
  await world.simulator.bring({ path: '/v1/calls/event', body: eventOf(long.id, { duration: '86400', start_time: '2020-01-01T00:00:00Z', end_time: '2030-01-01T00:00:00Z', price: '99' }) });
  assert.deepEqual((await entries(world)).at(-1), [20 * SECOND, 320 * SECOND]);
  await world.later(3 * 60 * MINUTE);
  await world.server.caretaker.round();
  await world.simulator.bring({ path: '/v1/calls/event', body: eventOf(lost.id) });
  assert.equal((await counted(world)).callMs, 340 * SECOND);
});

test('of two servers at the same step, and at the same end, the time counts once', async (t) => {
  const world = await heldWorld(t, { two: true });
  const call = await world.open();
  await world.later(20 * SECOND);
  const path = world.simulator.pathOf(call.waits.eventUrl[0]);
  const both = async (request: { readonly path: string; readonly body: string }): Promise<void> => {
    const first = world.simulator.bring(request);
    world.turnTo(1);
    const second = world.simulator.bring(request);
    world.turnTo(0);
    await Promise.all([first, second]);
  };
  await both({ path, body: JSON.stringify({ conversation_uuid: call.id, dtmf: { digits: '' }, speech: { results: [{ text: 'hello', confidence: '0.95' }] } }) });
  await world.later(10 * SECOND);
  await both({ path: '/v1/calls/event', body: eventOf(call.id) });
  const { callMs, turns } = await counted(world);
  assert.deepEqual([callMs, turns], [30 * SECOND, 1]);
});

test('the last step of a call that we end is free, also when the provider says so later', async (t) => {
  // The provider says that a call is over when our last words were heard.
  let world: CallWorld | undefined;
  world = await heldWorld(t, { onAsk: async (path) => (path.endsWith('/event') ? world?.later(12 * SECOND) : undefined) });
  const call = await world.open();
  await world.later(20 * SECOND);
  await call.say('hello');
  await world.later(15 * SECOND);
  await world.ok(SHOP, 'demo-operations', '/switches', { method: 'PUT', body: { mode: 'stopped', reason: 'a try' } });
  assert.match(said(await call.say('where is my order DS-20417')), /not available at the moment, so this call ends here/);
  assert.equal(call.ended, true);
  assert.equal((await counted(world)).callMs, 20 * SECOND);
});

test('signing in by digits is no turn, and neither is what is taken back with it', async (t) => {
  const world = await heldWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  const call = await world.open();
  await call.press('0');
  assert.equal((await counted(world)).turns, 1, 'asking for a person is a request like any other');
  assert.match(said(await world.keyIn(call, await world.digitsOf('cust-1'))), /You are signed in for this call/);
  const { turns, messages } = await counted(world);
  assert.deepEqual([turns, messages], [1, { call: 1 }]);
});

test('when the call minutes of a plan are used up a call can only ask for a person, and one that goes on ends after a sentence: not before a yes that is waited for, and not while a person is', async (t) => {
  const world = await heldWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  await givePlan(world, planWith('sandbar', { fee: '0', measures: { callMinutes: { included: 1, above: 'stop' } } }), monthOf(NOON));
  const [asked, waiting] = [await world.signedIn('cust-1'), await world.open()];
  await waiting.press('0');
  await world.later(70 * SECOND);
  assert.match(said(await asked.say('cancel order DS-20417')), /press 1 for yes, or 2 for no/);
  await world.later(11 * SECOND);
  const none = world.simulator.call();
  await none.dial();
  assert.match(said(await none.press('1')), /cannot take new requests at the moment.*For a person press 0/);
  assert.match(said(await none.silence()), /did not hear anything/);
  assert.match(said(await none.say('where is my order')), /cannot go on with calls at the moment/);
  assert.equal(none.ended, true);
  for (const asks of [(line: typeof none) => line.press('0'), (line: typeof none) => line.say('my parcel was stolen and where is my order')]) {
    const line = world.simulator.call();
    await line.dial();
    await line.press('1');
    assert.match(said(await asks(line)), /in the queue[^]*a member of staff writes/i);
    assert.doesNotMatch(said(await line.silence()), /cannot go on/);
    assert.equal(line.ended, false, 'they wait on the line');
  }
  assert.deepEqual((await world.ledger(SHOP, 'runtime.limit.passed')).map(({ data }) => [data['measure'], data['for']]), [['callMinutes', 'person'], ['callMinutes', 'urgent']]);
  const silent = world.simulator.call();
  await silent.dial();
  await silent.press('1');
  await silent.silence();
  assert.match(said(await silent.silence()), /cannot go on with calls/, 'the line is not held for nobody');
  assert.doesNotMatch(said(await waiting.silence()), /cannot go on/);
  assert.equal(waiting.ended, false, 'whoever waits for a person hears them');
  await asked.press('1');
  assert.equal((await world.outcomes(SHOP, 'orders.cancel_order')).at(-1), 'executed');
  assert.equal(asked.ended, false, 'and hears what was done');
  await world.later(11 * SECOND);
  const { turns } = await counted(world);
  assert.match(said(await asked.say('where is my order DS-20417')), /cannot go on with calls at the moment.*Nothing was done with what you said last/);
  assert.equal(asked.ended, true);
  assert.equal((await counted(world)).turns, turns);
  assert.deepEqual((await world.ledger(SHOP, 'metering.limit.reached')).map(({ data }) => data['measure']), ['callMinutes']);
  // Written, it goes on.
  assert.equal((await world.say(SHOP, await world.session(SHOP), 'hello')).status, 200);
  await givePlan(world, planWith('sandbar', { fee: '0', measures: { callMinutes: { included: 100, above: 'stop' } } }), monthOf(NOON));
  await world.later(11 * SECOND);
  assert.equal((await world.open()).ended, false);
});
