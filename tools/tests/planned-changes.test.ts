/** Planned actions in a whole server, with a real pack: a promoted model proposes a change, and loses that right with everything its pass is about. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DEVELOPMENT_KEYS, createPackLoader } from '@ameen/packs';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { RESERVED_TENANT, packIdentity } from '@ameen/server';
import { join } from 'node:path';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { modelWorld, byWords, type Upstream } from './model-routes.js';
import { ROOT, worldOf, type World } from './server-helpers.js';

const SHOP = 'demo-shop';
const SAYS = 'my order DS-20417, sort it out yourself';
const step = { by: { kind: 'staff', id: 'demo-owner' }, reason: 'for the test' } as const;

/** Wants the order cancelled whenever it may call anything, offered or not. */
const cancels: Upstream = (asked) => (asked.tools ? { calls: [{ name: asked.tools.find(({ function: { name } }) => name.includes('cancel_order'))?.function.name ?? 'orders.cancel_order', arguments: { order: 'DS-20417' } }] } : byWords(asked));

/** A deployment in which one model serves: examined and promoted, or taken over as it was. */
async function deployment(t: TestContext, how: 'promoted' | 'adopted'): Promise<World & { readonly id: string; ask(): Promise<any>; yes(session: string, answer: any): Promise<any> }> {
  const { config, fetcher, models } = modelWorld(t);
  models['now-model'] = cancels;
  models['next-model'] = cancels;
  const world = await worldOf(t, { config: { model: { ...config.model, firstStart: how === 'promoted' ? 'empty' : 'adopt' }, limits: { customerRequestsPerMinute: 10_000 } }, server: { fetcher } });
  const { modelLife } = world.server.modules;
  let id = '';
  if (how === 'promoted') {
    const loader = createPackLoader({ trust: { keys: DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), developmentKeys: 'accept' }, hooks: PACK_HOOKS });
    const packs = await loader.loadAll(join(ROOT, 'packs'));
    ({ id } = await modelLife.register('now', undefined, step));
    const { reports } = await modelLife.check(id, async () => packs.map((pack) => ({ pack: packIdentity(pack), passed: true, problems: [], sets: [] })), step);
    await modelLife.advance(id, 'promoted', reports[0]?.id ?? '', step);
  }
  const token = world.token(SHOP, 'cust-1');
  return {
    ...world, id,
    async ask() {
      const session = await world.session(SHOP, token);
      const answer = await world.say(SHOP, session, SAYS, { token });
      assert.equal(answer.status, 200, answer.text);
      return { session, ...answer.json };
    },
    yes: async (session) => (await world.say(SHOP, session, 'yes', { token })).json,
  };
}
/** Changes a document of the platform's own as somebody with a way to the store could. */
async function rewrite({ server: { modules: { store } } }: World, collection: string, id: string, change: (value: any) => void): Promise<void> {
  const kept = await store.storage.documents.get(tenantScope(RESERVED_TENANT), collection, id);
  const value = structuredClone(kept?.value);
  change(value);
  await store.storage.documents.put(tenantScope(RESERVED_TENANT), collection, id, value as never, { ifVersion: kept?.version ?? 0 });
}
const refusals = async (world: World) => (await world.ledger(SHOP, 'runtime.action.refused')).filter(({ data }) => data['reason'] === 'model').length;

test('a promoted model proposes a change to a real pack; the customer is asked, and nothing happens before', async (t) => {
  const world = await deployment(t, 'promoted');
  const asked = await world.ask();
  assert.equal(asked.status, 'needs_confirmation', JSON.stringify(asked));
  assert.deepEqual((await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed'), []);
  const done = await world.yes(asked.session, asked);
  assert.equal(done.status, 'answered', JSON.stringify(done));
  assert.deepEqual((await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed'), ['executed']);
});

test('a model that was taken over without an examination may only name a change, and that is on record', async (t) => {
  const world = await deployment(t, 'adopted');
  const answer = await world.ask();
  // It gave the number of the order as well. That is not taken from it: the customer is asked only whether the change is wanted.
  assert.equal(answer.status, 'needs_confirmation', JSON.stringify(answer));
  assert.deepEqual(answer.ui[0].props.arguments, {});
  assert.deepEqual(await world.outcomes(SHOP, 'orders.cancel_order'), []);
  assert.equal((await world.ledger(SHOP, 'runtime.changes.withheld')).length, 1);
});

for (const [name, change] of [
  ['the model is taken back', async (world: World, id: string) => {
    const { modelLife } = world.server.modules;
    const next = (await modelLife.routes()).find(({ route }) => route === 'next');
    // There has to be one to go back to.
    await rewrite(world, 'models.inventory', 'current', ({ entries }) => entries.push({ ...next, id: 'other', stage: 'adopted', since: '2026-12-27T00:00:00.000Z', by: step.by, reports: [] }));
    await modelLife.takeBack(id, step);
  }],
  ['its report is changed in the store', async (world: World, id: string) => rewrite(world, 'models.reports', (await world.server.modules.modelLife.list()).find((one) => one.id === id)?.reports[0]?.id ?? '', ({ report }) => { report.madeAt = '2030-01-01T00:00:00.000Z'; })],
] as const) {
  test(`a yes to a proposed change is refused once ${name}`, async (t) => {
    const world = await deployment(t, 'promoted');
    const asked = await world.ask();
    assert.equal(asked.status, 'needs_confirmation');
    await change(world, world.id);
    const answer = await world.yes(asked.session, asked);
    assert.equal(answer.status, 'refused', JSON.stringify(answer));
    assert.deepEqual((await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed'), []);
    assert.equal(await refusals(world), 1);
  });
}
