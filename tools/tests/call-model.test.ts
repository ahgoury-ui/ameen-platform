/** What a model outside is given of whoever calls, or writes in the chat, held at what its provider receives: not their name, and nothing at all once it is not known whose name to hide. Decisions 0093 and 0126. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SHOP, callWorld } from './call-kit.js';
import { modelWorld } from './model-routes.js';
import { watched, type Before } from './admin-helpers.js';

const ASKS = 'This is Zeno Sample, what does the pink bicycle cost';

async function place(t: TestContext) {
  const models = modelWorld(t);
  const seen: string[] = [];
  const answer = models.models['now-model'] as (asked: never) => string;
  models.models['now-model'] = (asked) => (seen.push(JSON.stringify(asked)), answer(asked as never));
  let run: Before | undefined;
  const world = await callWorld(t, { config: models.config, fetcher: models.fetcher, wrapStore: watched((call, args) => run?.(call, args)) });
  return { world, seen, before: (next: Before | undefined) => void (run = next) };
}

test('the name of a caller who has signed in does not reach a model outside, and once their sign-in is over no model is asked', async (t) => {
  const { world, seen, before } = await place(t);
  const call = await world.signedIn('cust-1', { name: 'Zeno Sample' });
  seen.length = 0;
  await call.say(ASKS);
  assert.ok(seen.length > 0, 'a model was asked');
  assert.ok(seen.every((sent) => !/Zeno|Sample/.test(sent)), seen.join('\n').slice(0, 2000));
  assert.ok(seen.some((sent) => /pink bicycle/.test(sent)));
  // The turn has begun, and the next that reads the record of the call finds the sign-in over. No hour passes: a turn that takes one is stopped for that alone.
  seen.length = 0;
  let over = 0;
  before((name, args) => {
    if (name !== 'kv.set' || args[1] !== 'runtime.sessions') return;
    before(async (next, [scope, space, key]) => {
      if (next !== 'kv.get' || space !== 'server.calls') return;
      before(undefined);
      const found = await world.server.modules.store.storage.kv.get(scope as never, space, key as string) as unknown as { value: { signedIn: object } };
      over += 1;
      return { instead: { ...found, value: { ...found.value, signedIn: { ...found.value.signedIn, until: 0 } } } };
    });
  });
  await call.say(ASKS);
  assert.equal(over, 1);
  assert.deepEqual(seen, []);
});

test('the name in the token of whoever writes in the chat does not reach a model outside either', async (t) => {
  const { world, seen } = await place(t);
  const token = world.signIn.token(SHOP, 'cust-1', { name: 'Zeno Sample' });
  const sessionId = await world.session(SHOP, token);
  const { status, text } = await world.call(SHOP, '/v1/chat', { token, body: { sessionId, idempotencyKey: 'k-model-test', input: { kind: 'text', text: ASKS } } });
  assert.equal(status, 200, text);
  assert.ok(seen.length > 0, 'a model was asked');
  assert.ok(seen.every((sent) => !/Zeno|Sample/.test(sent)), seen.join('\n').slice(0, 2000));
});
