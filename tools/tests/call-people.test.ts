/** What a member of staff writes to somebody who is on the telephone: all of it is heard, by whoever asked, and by nobody after they became somebody else. Decision 0126. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { QUEUES } from './admin-helpers.js';
import type { SimulatedCall } from '../lib/call-simulator.mjs';
import { SHOP, callWorld, said } from './call-kit.js';
import { key } from './server-helpers.js';

async function place(t: TestContext) {
  const world = await callWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
  const desk = (path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, 'demo-desk', path, body === undefined ? {} : { body });
  const cases = async (): Promise<any[]> => (await desk('/cases')).items;
  return {
    world, desk, cases,
    asks: async (call: SimulatedCall): Promise<string> => {
      const heard = said(await call.press('0'));
      return /press 1 for yes/.test(heard) ? said(await call.press('1')) : heard;
    },
    take: async (): Promise<string> => {
      const open = (await cases()).filter(({ state }) => state === 'waiting');
      assert.equal(open.length, 1, JSON.stringify(open));
      await desk(`/cases/${open[0].id}/take`, {});
      return `/cases/${open[0].id}`;
    },
  };
}

test('a long message of a member of staff is said to its end, in as many parts as it needs', async (t) => {
  const { world, desk, asks, take } = await place(t);
  const call = await world.signedIn('cust-1');
  await asks(call);
  const at = await take();
  const text = `${'We looked at the parcel again and it is on its way '.repeat(39)}and the last figure of it is 7431`.slice(-2000);
  await desk(`${at}/message`, { text, key: key() });
  const heard = await call.silence();
  assert.ok(heard.length > 2);
  assert.ok(said(heard).endsWith('the last figure of it is 7431.'), said(heard).slice(-200));
  assert.equal((said(heard).match(/looked/g) ?? []).length, (text.match(/looked/g) ?? []).length);
});

test('what somebody unknown asked a person for is closed when they sign in, for the desk too, and that is said; what a person wrote before is still read', async (t) => {
  const { world, desk, cases, asks, take } = await place(t);
  const call = await world.open();
  assert.match(await asks(call), /If you sign in, that request is closed/);
  const at = await take();
  await desk(`${at}/message`, { text: 'Which colour is the bicycle?', key: key() });
  const heard = said(await world.keyIn(call, await world.digitsOf('cust-1')));
  // The caller hears the message at the next thing they do, which is the 9.
  const before = said(call.said);
  assert.equal((before.match(/Which colour is the bicycle/g) ?? []).length, 1);
  assert.match(heard, /You are signed in for this call[\s\S]*before you signed in is closed[\s\S]*press 0/);
  assert.deepEqual((await cases()).filter(({ state }) => state !== 'closed'), []);
  assert.equal((await world.ask(SHOP, 'demo-desk', `${at}/message`, { method: 'POST', body: { text: 'Hello?', key: key() } })).status, 409);
  assert.deepEqual((await world.ledger(SHOP, 'runtime.case.closed')).map(({ data }) => data['end']), ['left']);
  // Asked again it is theirs, and the answer reaches them.
  assert.match(await asks(call), /After the call you find it in the chat on our site/);
  const next = await take();
  assert.notEqual(next, at);
  await desk(`${next}/message`, { text: 'It is on its way.', key: key() });
  assert.match(said(await call.silence()), /A member of staff writes:\nIt is on its way/);
  // Who asked nobody before hears nothing of a request.
  assert.doesNotMatch(said(await world.keyIn(await world.open(), await world.digitsOf('cust-2'))), /is closed/);
});
