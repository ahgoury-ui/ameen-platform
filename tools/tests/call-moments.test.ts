/** A step of a call whose work ends in the middle: the store fails once, or the server stops, at every single write. Whoever goes on with it says what was done. Decision 0126. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import type { SimulatedCall } from '../lib/call-simulator.mjs';
import { QUEUES, watched, type Before } from './admin-helpers.js';
import { SHOP, callWorld, said, scope, type CallWorld } from './call-kit.js';

const WRITES = /\.(set|put|delete|increment|append|trim|enqueue|complete|fail)$/;
const GONE = new Error('the store is gone');
const NOT_KNOWN = /not known (yet how it ended|whether)[\s\S]*(look on our site|check before you try again)/;
const NOT_DONE = /Nothing was changed\. Please ask again|This could not be completed/;
const DAY = 25 * 3_600_000;

interface Kind {
  readonly name: string;
  /** The call right before the step. */
  readonly before: (world: CallWorld) => Promise<SimulatedCall>;
  readonly act: (call: SimulatedCall) => Promise<unknown>;
  /** The part of the answer that says it was done. */
  readonly told: RegExp;
}
const queued = new Set<CallWorld>();
const digits = new Map<SimulatedCall, string>();
const asked = async (world: CallWorld): Promise<SimulatedCall> => {
  const call = await world.signedIn('cust-1');
  assert.match(said(await call.say('cancel order DS-20417')), /press 1 for yes/);
  return call;
};
const KINDS: readonly Kind[] = [
  { name: 'the key that says yes', before: asked, act: (call) => call.press('1'), told: /Status: cancelled/ },
  {
    name: 'the digits of a sign-in', told: /You are signed in for this call/,
    async before(world) {
      const call = await world.open();
      await call.press('9');
      digits.set(call, await world.digitsOf('cust-1'));
      return call;
    },
    act: (call) => call.press(String(digits.get(call))),
  },
  {
    name: 'the digits of somebody whose request waits for a person', told: /You are signed in for this call[\s\S]*before you signed in (is closed|does not go on here)/,
    async before(world) {
      if (!queued.has(world)) await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
      queued.add(world);
      const call = await world.open();
      assert.match(said(await call.press('0')), /that request is closed/);
      await call.press('9');
      digits.set(call, await world.digitsOf('cust-1'));
      return call;
    },
    act: (call) => call.press(String(digits.get(call))),
  },
  {
    name: 'the key that agrees', told: /What can I do for you/,
    async before(world) {
      const call = world.simulator.call();
      await call.dial();
      return call;
    },
    act: (call) => call.press('1'),
  },
];

async function place(t: TestContext) {
  let run: Before | undefined;
  let onAsk: () => void | Promise<void> = () => undefined;
  const between = watched((call, args) => (call === 'tenants.list' ? { instead: { items: [] } } : run?.(call, args)));
  const world = await callWorld(t, { wrapStore: between, onAsk: () => onAsk() });
  return { world, before: (next: Before | undefined) => void (run = next), asks: (next: () => void | Promise<void>) => void (onAsk = next) };
}

for (const kind of KINDS) {
  test(`${kind.name}: when the store fails once, or the server stops, at any write of it, the caller is still told what was done, and it is done once`, { timeout: 15 * 60_000 }, async (t) => {
    const { world, before, asks } = await place(t);
    let [after, sum] = [0, 0];
    /** Of all that is on record by now: it is more than one page. */
    const executed = async (): Promise<number> => {
      for (;;) {
        const { records } = await world.server.modules.trust.ledger.read(scope, { afterSequence: after, limit: 500 });
        sum += records.filter(({ kind: what, body }) => what === 'receipt' && body['requestedActionId'] === 'orders.cancel_order' && body['outcome'] === 'executed').length;
        after = records.at(-1)?.sequence ?? after;
        if (records.length === 0) return sum;
      }
    };
    async function one(gone: number, how: 'fails' | 'stops') {
      // What one customer may have cancelled in a day is limited.
      await world.later(DAY);
      const call = await kind.before(world);
      const had = await executed();
      let [writes, down, where] = [0, false, ''];
      before((name, args) => {
        if (down) throw GONE;
        if (!WRITES.test(name)) return;
        writes += 1;
        if (writes !== gone) return;
        where = `${name} ${String(args[1])}`;
        down = how === 'stops';
        throw GONE;
      });
      let requests = 0;
      asks(async () => {
        requests += 1;
        // The provider asks another server, and that one goes on: the time a slow answer is waited for passes.
        if (down && requests > 1) down = false;
        if (requests > 2) await world.later(61_000);
      });
      const at = call.said.length;
      await kind.act(call);
      before(undefined);
      asks(() => undefined);
      return { writes, where, text: said(call.said.slice(at)), executed: (await executed()) - had, ended: call.ended };
    }
    const wanted = await one(0, 'fails');
    assert.match(wanted.text, kind.told);
    let others = 0;
    for (const how of ['fails', 'stops'] as const) {
      for (let gone = 1; ; gone += 1) {
        const got = await one(gone, how);
        if (got.where === '') break;
        const what = `${how} at write ${gone}, ${got.where}: ${JSON.stringify(got)}`;
        assert.ok(got.executed <= wanted.executed, what);
        if (got.executed === wanted.executed && kind.told.test(got.text)) continue;
        // What the channel itself writes costs nobody their answer. Where the turn broke, its engine says how far it came, or that nobody knows.
        assert.doesNotMatch(got.where, /server\./, what);
        assert.ok(NOT_KNOWN.test(got.text) || (got.executed === 0 && NOT_DONE.test(got.text)), what);
        others += 1;
      }
    }
    t.diagnostic(`${wanted.writes} writes, ${others} told how far the engine came`);
  });
}
