/** The row of steps of a call: each is done once, on whichever server and however often the provider asks; what may not go on ends with a sentence. Decision 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuntimeMode } from '@ameen/agent-runtime';
import { withTenant } from '@ameen/kernel';
import type { SimulatedCall } from '../lib/call-simulator.mjs';
import { watched } from './admin-helpers.js';
import { NOON, NOTHING, SHOP, callWorld, eachLine, said, scope, type CallOptions, type CallWorld } from './call-kit.js';

const lineTest = eachLine((name, run) => void test(name, run));

const MINUTE = 60_000;
const actor = { kind: 'staff', id: 'demo-security' } as const;
const executed = async (world: CallWorld): Promise<number> => (await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed').length;
const turns = async (world: CallWorld): Promise<number> => (await world.ledger(SHOP, 'runtime.turn.completed')).length;
const ask = async (call: SimulatedCall): Promise<void> => assert.match(said(await call.say('cancel order DS-20417')), /press 1 for yes/);

/** A shop whose turns wait, once `held` was called, until they are let go. */
async function slow(options: CallOptions, t: Parameters<typeof callWorld>[0]) {
  let gate: Promise<void> | undefined;
  let free: () => void = () => undefined;
  const world = await callWorld(t, { ...options, wrapStore: watched(async (call, args) => {
    if (gate && call === 'kv.set' && args[1] === 'runtime.results') await gate;
  }) });
  return { world, held: () => void (gate = new Promise((resolve) => (free = resolve))), free: () => (free(), (gate = undefined)) };
}

lineTest('a request that comes twice, also at the same moment, gets the same script and is done once; one from earlier gets nothing done', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  await ask(call);
  await call.press('1');
  const [before, count] = [await call.again(), await turns(world)];
  assert.match(before.text, /cancelled/);
  const same = await Promise.all([1, 2, 3, 4].map(() => call.again()));
  assert.ok(same.every(({ status, text }) => status === 200 && text === before.text));
  assert.deepEqual([(await call.again(-2)).status, (await call.again(1)).status, (await call.again(0)).status], [1, 2, 3].map(() => NOTHING[world.form]));
  assert.deepEqual([await turns(world), await executed(world)], [count, 1]);
  // Four at once of a step nobody has worked on yet.
  await ask(call);
  let reached = 0;
  const { ask: bring } = world.simulator;
  world.simulator.ask = async (...asked) => {
    const all = await Promise.all([1, 2, 3, 4].map(() => bring(...asked)));
    reached += new Set(all.map(({ text }) => text)).size;
    return all[0] as Awaited<ReturnType<typeof bring>>;
  };
  assert.match(said(await call.press('1')), /cancelled/);
  assert.deepEqual([reached, await executed(world)], [1, 2]);
});

lineTest('a step that nobody was asked for is not taken', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.open();
  const asked = call.requests.at(-1) as { path: string; body: string };
  const { status } = await world.simulator.bring({ ...asked, path: asked.path.replace(/n=\d+/, 'n=9') });
  assert.equal(status, NOTHING[world.form]);
  for (const wrong of ['', '?n=0', '?n=x', '?n=1.5']) assert.equal((await world.simulator.bring({ ...asked, path: `/v1/calls/step${wrong}` })).status, 400, wrong);
  assert.equal(await turns(world), 0);
});

lineTest('while a turn takes long the caller hears that something happens, and then its answer, once', async (t, _callWorld, form) => {
  const { world, held, free } = await slow({ form }, t);
  const call = await world.signedIn('cust-1');
  await ask(call);
  held();
  const answer = call.press('1');
  setTimeout(free, 4000);
  const heard = said(await answer);
  assert.match(heard, /^One moment, I am working on it\.\n[\s\S]*cancelled/);
  assert.equal(await executed(world), 1);
});

lineTest('what takes longer than a minute is not called done or not done: the call ends with where to look', async (t, _callWorld, form) => {
  let waits = false;
  let world: CallWorld | undefined;
  const made = await slow({ form, onAsk: async () => (waits ? world?.later(25_000) : undefined) }, t);
  world = made.world;
  const call = await world.signedIn('cust-1');
  await ask(call);
  made.held();
  waits = true;
  const heard = said(await call.press('1'));
  assert.match(heard, /it is not known yet how it ended[\s\S]*look on our site or ask a member of staff/);
  assert.doesNotMatch(heard, /not carried out|cancelled/);
  assert.equal(call.ended, true);
  made.free();
  await world.server.modules.calls.settled();
  assert.equal(await executed(world), 1, 'and it came to its end');
});

lineTest('two servers of one deployment take the steps of one call in any order, and a step that both get is done once', async (t, callWorld) => {
  const world = await callWorld(t, { two: true });
  const call = await world.signedIn('cust-1');
  world.turnTo(1);
  await ask(call);
  world.turnTo(0);
  const { ask: bring } = world.simulator;
  world.simulator.ask = async (...asked) => {
    world.turnTo(0);
    const first = bring(...asked);
    // The first of them has read which server it goes to.
    await new Promise((resolve) => setTimeout(resolve, 20));
    world.turnTo(1);
    const [one, other] = await Promise.all([first, bring(...asked)]);
    return [one, other].find(({ text }) => /cancelled/.test(text)) ?? one;
  };
  assert.match(said(await call.press('1')), /cancelled/);
  assert.equal(await executed(world), 1);
});

lineTest('the kill switch, safe mode and turning the channel off end a call at its next step, with what waited said not to be done; nothing new is done', async (t, callWorld) => {
  const world = await callWorld(t);
  const { runtime, calls, mode: shared } = world.server.modules;
  const set = (mode: RuntimeMode): Promise<unknown> => withTenant(world.tenant, () => runtime.switches.set(scope, { mode, by: actor, reason: 'test' })).then(() => shared.refresh());
  for (const mode of ['stopped', 'safe'] as RuntimeMode[]) {
    const call = await world.signedIn('cust-1');
    await ask(call);
    const count = await turns(world);
    await set(mode);
    assert.match(said(await call.press('1')), /What waited for your answer was not carried out\.\nThe assistant is not available at the moment, so this call ends here/, mode);
    assert.deepEqual([call.ended, await turns(world), await executed(world)], [true, count, 0]);
    assert.match(said(await world.simulator.call().dial()), /not available at the moment/, 'and nobody new is taken');
    await set('normal');
  }
  const call = await world.signedIn('cust-1');
  await ask(call);
  await withTenant(world.tenant, () => calls.settings.off(scope, { actor, reason: 'test' }));
  // The provider reaches nobody then, and says the sentence it was given for that.
  assert.match(said(await call.press('1')), /This call cannot go on\. If you asked for something and heard no answer to it, it is not known/);
  assert.deepEqual([call.ended, await executed(world)], [true, 0]);
});

lineTest('what a turn had done before the stop is still told', async (t, callWorld) => {
  const world = await callWorld(t);
  const { runtime, mode } = world.server.modules;
  const call = await world.signedIn('cust-1');
  await ask(call);
  await call.press('1');
  await withTenant(world.tenant, () => runtime.switches.set(scope, { mode: 'stopped', by: actor, reason: 'test' }));
  await mode.refresh();
  assert.match((await call.again()).text, /cancelled/, 'the provider asks for it again');
  assert.match(said(await call.say('hello')), /not available at the moment/);
  assert.equal(await executed(world), 1);
});

lineTest('a call lasts half an hour, a tenant has its minutes of a day, and thirty calls begin in a minute: what is over is said, and recorded once', async (t, callWorld) => {
  const world = await callWorld(t, { minutesPerDay: 40, held: NOON });
  const long = await world.signedIn('cust-1');
  await ask(long);
  await world.later(31 * MINUTE);
  assert.match(said(await long.press('1')), /What waited for your answer was not carried out\.\nThe time of this call is over/);
  assert.equal(await executed(world), 0);
  const second = await world.open();
  await world.later(10 * MINUTE);
  await second.say('hello');
  assert.match(said(await second.say('hello')), /The time of this call is over/, 'the minutes of the day are used up');
  assert.match(said(await world.simulator.call().dial()), /We cannot take this call now/);
  const limits = async (): Promise<unknown[]> => (await world.ledger(SHOP, 'server.limit.reached')).map(({ data }) => data['limit']);
  assert.deepEqual(await limits(), ['call_minutes']);
  await world.later(24 * 60 * MINUTE);
  const heard = await Promise.all(Array.from({ length: 33 }, () => world.simulator.call().dial()));
  assert.equal(heard.filter((one) => /We cannot take this call now/.test(said(one))).length, 3);
  assert.deepEqual(await limits(), ['call_minutes', 'calls']);
});

lineTest('somebody who hangs up leaves nothing of the call behind, and a turn that still runs comes to its end', async (t, _callWorld, form) => {
  const { world, held, free } = await slow({ form }, t);
  const call = await world.signedIn('cust-1');
  await ask(call);
  held();
  // Whoever has hung up hears nothing of it any more.
  const unheard = call.press('1').catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await call.hangUp();
  free();
  await world.server.modules.calls.settled();
  await unheard;
  assert.equal(await executed(world), 1);
  const { kv } = world.server.modules.store.storage;
  for (const name of ['server.calls', 'server.calls.codes', 'server.calls.linked']) assert.deepEqual((await kv.list(scope, name, {})).items, [], name);
  assert.match((await call.again(-1)).text, /This call cannot go on/);
});
