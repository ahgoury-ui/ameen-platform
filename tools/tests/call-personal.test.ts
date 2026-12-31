/** What is kept of a caller, the copy they can have, and an erasure at any moment of a call. Decisions 0113 and 0126. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { StoreAdapter } from '@ameen/store';
import { watched, type Before } from './admin-helpers.js';
import { callWorld, said, scope, type CallWorld } from './call-kit.js';
import { everything } from './personal-data-kit.js';

/** What stays on purpose: the ledger and the marks of the erasure itself. */
const KEPT = /^(ledger|trust\.)/;
const actor = { kind: 'staff', id: 'demo-privacy' } as const;

async function place(t: TestContext) {
  let raw: StoreAdapter | undefined;
  let run: Before | undefined;
  const between = watched((call, args) => (call === 'tenants.list' ? { instead: { items: [] } } : run?.(call, args)));
  const world: CallWorld = await callWorld(t, { wrapStore: (store) => between((raw = store)) });
  const { requests } = world.server.modules.trust;
  return {
    world, before: (next: Before | undefined) => void (run = next),
    fulfil: async (subjectId: string, type: 'access' | 'erasure'): Promise<any> => requests.fulfil(scope, (await requests.open(scope, { subjectId, type, channel: 'web', actor })).id, { actor }),
    left: async (...names: readonly string[]): Promise<string[]> => [...await everything({ raw: (raw as unknown as StoreAdapter).storage }, scope)].filter(([where, text]) => !KEPT.test(where) && names.some((name) => text.includes(name))).map(([where]) => where),
  };
}

test('the copy of a customer says that they called and that digits were shown, without the digits; an erasure ends the sign-in in a running call', async (t) => {
  const { world, fulfil, left } = await place(t);
  const call = await world.signedIn('cust-1');
  await call.say('where is my order DS-20417');
  const digits = await world.digitsOf('cust-1');
  const copy = JSON.stringify((await fulfil('cust-1', 'access')).data?.calls ?? []);
  assert.match(copy, /calledAt/);
  assert.match(copy, /digitsShownUntil/);
  assert.ok(!copy.includes(digits));
  await fulfil('cust-1', 'erasure');
  assert.deepEqual(await left('"cust-1"', '20417'), []);
  const heard = said(await call.say('where is my order DS-20417'));
  assert.match(heard, /This call cannot go on/);
  assert.doesNotMatch(heard, /2 0 4 1 7/);
  const other = await world.open();
  assert.match(said(await world.keyIn(other, digits)), /not the digits our site shows now/, 'the digits went too');
});

test('nothing that names a customer outlives the index by which an erasure finds it: every place of a call has an end, and the index has the last', async (t) => {
  const ends = new Map<string, number>();
  const { world, before } = await place(t);
  before((call, args) => {
    if (call === 'kv.set' && /^server\.calls(\.codes|\.linked)?$/.test(String(args[1]))) ends.set(`${args[1]}/${args[2]}`, world.now() + Number(args[4]?.ttlMs));
  });
  const call = await world.signedIn('cust-1');
  await call.say('hello');
  await world.digitsOf('cust-1');
  before(undefined);
  assert.ok([...ends.values()].every(Number.isFinite));
  let pairs = 0;
  for (const [place, until] of ends) {
    const [, mark, name] = /^server\.calls\.linked\/[^.]+\.(call|code)\.(.+)$/.exec(place) ?? [];
    if (mark === undefined) continue;
    pairs += 1;
    const held = ends.get(mark === 'call' ? `server.calls/${name}` : `server.calls.codes/${name}`);
    assert.ok(held !== undefined && until > held, `${place} ends before what it leads to`);
  }
  assert.equal(pairs, 3, 'the call, the digits that were used in it, and those shown after');
});

for (const [name, begin, act] of [
  ['a step', async (world: CallWorld, who: string) => world.signedIn(who), async (call: Awaited<ReturnType<CallWorld['open']>>) => call.say('where is my order DS-20417')],
  ['the digits', async (world: CallWorld) => {
    const call = await world.open();
    await call.press('9');
    return call;
  }, async (call: Awaited<ReturnType<CallWorld['open']>>, digits: string) => call.press(digits)],
] as const) {
  test(`an erasure at any moment of ${name} is not undone by it, and nothing of theirs is said after it`, { timeout: 10 * 60_000 }, async (t) => {
    const { world, before, fulfil, left } = await place(t);
    let moments = 0;
    for (let at = 1; ; at += 1) {
      const who = `cust-moment-${at}`;
      const call = await begin(world, who);
      const digits = name === 'the digits' ? await world.digitsOf(who) : '';
      let [seen, busy] = [0, false];
      before(async (what, args) => {
        if (busy || !/^kv\.(set|put|delete)$/.test(what) || !/^server\.calls/.test(String(args[1])) || (seen += 1) !== at) return;
        busy = true;
        await fulfil(who, 'erasure');
        busy = false;
      });
      await act(call, digits);
      before(undefined);
      if (seen < at) break;
      moments += 1;
      assert.deepEqual(await left(`"${who}"`), [], `an erasure before write ${at}`);
      if (!call.ended) assert.doesNotMatch(said(await call.say('hello')), /signed in/);
    }
    t.diagnostic(`${moments} moments`);
    assert.ok(moments >= 2, String(moments));
  });
}
