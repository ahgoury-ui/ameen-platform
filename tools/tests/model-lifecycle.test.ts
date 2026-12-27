/** The way of a model into service in a whole server: over the admin API, with the packs as they are, and with customers. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ModelEntry } from '@ameen/evals';
import { platformScope } from '@ameen/kernel';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { PLATFORM, adminWorld, type AdminWorld } from './admin-helpers.js';
import { broken, byWords, checkedModel, modelWorld, undecided, type ModelWorld, type Upstream } from './model-routes.js';

const SHOP = 'demo-shop';
const MODELS = '/platform/models';
type Seen = ModelEntry & { readonly next?: string; readonly wanting?: readonly string[]; readonly samples?: { readonly shadow: { readonly calls: number; readonly agreed: number } } };

interface Life extends AdminWorld, Pick<ModelWorld, 'models' | 'asked'> {
  readonly entry: (id: string) => Promise<Seen>;
  readonly post: (path: string, body: object) => Promise<any>;
  /** Names the new model and has it examined. */
  readonly examined: () => Promise<Seen>;
  readonly advance: (id: string, to: string) => Promise<any>;
  /** One conversation with one request that rules leave open. */
  readonly customer: () => Promise<void>;
}

async function life(t: TestContext, next: Upstream = byWords): Promise<Life> {
  const { config, fetcher, models, asked } = modelWorld(t, next);
  const world = await adminWorld(t, { config: { ...config, limits: { customerRequestsPerMinute: 10_000 } }, server: { fetcher } });
  const { ok, twoPeople, server: { modules: { modelLife, models: gateway } } } = world;
  const post = (path: string, body: object): Promise<any> => ok(PLATFORM, 'demo-owner', path, { body: { reason: 'for the test', ...body } });
  const entry = async (id: string): Promise<Seen> => (await ok(PLATFORM, 'demo-operator', MODELS)).items.find((one: Seen) => one.id === id);
  // Both were there when the deployment began. The second one is given up, to be brought in as a new one is.
  const [first] = (await ok(PLATFORM, 'demo-operator', MODELS)).items.filter(({ route }: Seen) => route === 'next');
  await post(`${MODELS}/${first.id}/take-back`, {});
  return {
    ...world, models, asked, entry, post,
    advance: (id, to) => twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${MODELS}/${id}/advance`, { to }),
    async examined() {
      const { model } = await post(MODELS, { route: 'next', replaces: 'now' });
      assert.deepEqual(await post(`${MODELS}/${model.id}/check`, {}), { started: true });
      assert.equal((await world.ask(PLATFORM, 'demo-owner', `${MODELS}/${model.id}/check`, { body: { reason: 'at once' } })).status, 409, 'one at a time');
      for (let i = 0; i < 1200; i += 1) {
        const now = await entry(model.id);
        if (now.stage !== 'registered') return now;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('the examination did not end');
    },
    async customer() {
      const answer = await world.say(SHOP, await world.session(SHOP), 'the staff ignored me');
      assert.equal(answer.status, 200, answer.text);
      await gateway.settled();
      await modelLife.settled();
    },
  };
}

test('a deliberately worse model is examined, rejected, and never meets a customer', async (t) => {
  const world = await life(t, undecided);
  const entry = await world.examined();
  assert.equal(entry.stage, 'rejected');
  const { report, valid } = await world.ok(PLATFORM, 'demo-platform-auditor', `${MODELS}/reports/${entry.reports[0]?.id}`);
  assert.deepEqual([valid, report.passed, report.model.model, report.beside.model], [true, false, 'next-model', 'now-model']);
  assert.ok(report.problems.some((problem: string) => problem.startsWith('generic: routing-open: ')), report.problems.join('; '));
  assert.ok(report.packs[0].sets.some(({ failed }: { failed: unknown[] }) => failed.length > 0), 'and names the cases');
  for (const to of ['shadow', 'canary', 'promoted']) assert.equal((await world.ask(PLATFORM, 'demo-owner', `${MODELS}/${entry.id}/advance`, { body: { to, reason: 'all the same' } })).status, 409, to);
  world.asked.length = 0;
  await world.customer();
  assert.deepEqual([...new Set(world.asked)], ['now-model']);
});

test('a model that passed: beside the one in service, on trial, and taken back by itself when it gets worse', async (t) => {
  const world = await life(t);
  const { id, stage, next, wanting } = await world.examined();
  assert.deepEqual([stage, next, wanting], ['checked', 'shadow', []]);
  assert.equal((await world.ask(PLATFORM, 'demo-owner', `${MODELS}/${id}/advance`, { body: { to: 'promoted', reason: 'at once' } })).status, 409);
  // One person alone brings it no nearer to the customers.
  const { change } = await world.post(`${MODELS}/${id}/advance`, { to: 'shadow' });
  assert.equal((await world.ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/decision`, { body: { approve: true } })).status, 403);
  assert.equal((await world.ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/apply`, { body: {} })).status, 409);
  await world.decide(PLATFORM, 'demo-owner', 'demo-owner-2', change.id);

  for (let i = 0; i < 20; i += 1) await world.customer();
  const beside = await world.entry(id);
  assert.deepEqual([beside.stage, beside.samples?.shadow.calls, beside.samples?.shadow.agreed, beside.wanting], ['shadow', 40, 40, []], 'each customer is two calls: which agent, and which of its actions');
  const { items } = await world.ok(SHOP, 'demo-auditor', '/usage?limit=100');
  assert.deepEqual([...new Set(items.map((one: any) => one.route ?? one.routeId))], ['now'], 'the tenant pays for the model that served');
  await world.advance(id, 'canary');

  world.models['next-model'] = broken;
  for (let i = 0; i < 200 && (await world.entry(id)).stage === 'canary'; i += 1) await world.customer();
  const after = await world.entry(id);
  assert.deepEqual([after.stage, after.by.kind, after.reason], ['rolled_back', 'system', 'regression in failed']);
  world.asked.length = 0;
  for (let i = 0; i < 10; i += 1) await world.customer();
  assert.deepEqual([...new Set(world.asked)], ['now-model']);
  const report = await world.ok(PLATFORM, 'demo-platform-auditor', `${MODELS}/reports/${after.reports.at(-1)?.id}`);
  assert.deepEqual([report.valid, report.report.kind, report.report.passed], [true, 'canary', false]);
  assert.doesNotMatch(JSON.stringify(report), /demo-shop|ignored/, 'and nothing of a tenant or a customer is in it');
  assert.equal((await world.server.modules.trust.ledger.verify(platformScope())).ok, true);
});

test('what two persons decided on holds for that report alone, and for a model that is still there', async (t) => {
  const { config, fetcher } = modelWorld(t);
  const world = await adminWorld(t, { config, server: { fetcher } });
  const { modelLife } = world.server.modules;
  const id = await checkedModel(modelLife);
  const asked = async (): Promise<string> => (await world.ok(PLATFORM, 'demo-owner', `${MODELS}/${id}/advance`, { body: { to: 'shadow', reason: 'for the test' } })).change.id;
  const decided = async (change: string): Promise<number> => {
    const decision = await world.ask(PLATFORM, 'demo-owner-2', `/platform/changes/${change}/decision`, { body: { approve: true } });
    return decision.status === 200 ? (await world.ask(PLATFORM, 'demo-owner', `/platform/changes/${change}/apply`, { body: {} })).status : decision.status;
  };
  const first = await asked();
  const packs = (await modelLife.report((await modelLife.list()).find((one) => one.id === id)?.reports[0]?.id ?? ''))?.report.packs ?? [];
  await modelLife.check(id, async () => packs, { by: { kind: 'staff', id: 'demo-owner' }, reason: 'once more' });
  assert.equal(await decided(first), 409, 'another report needs another decision');
  assert.equal((await modelLife.list()).find((one) => one.id === id)?.stage, 'checked');
  const second = await asked();
  await modelLife.takeBack(id, { by: { kind: 'staff', id: 'demo-owner' }, reason: 'given up' });
  assert.equal(await decided(second), 409);
  assert.equal((await modelLife.list()).find((one) => one.id === id)?.stage, 'withdrawn');
});

test('a server on a store that lasts does not take models over without being told to', async (t) => {
  const { config, fetcher } = modelWorld(t);
  const directory = mkdtempSync(join(tmpdir(), 'ameen-first-'));
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  const start = (firstStart?: string) => startServer({ config: { environment: 'test', store: { kind: 'sqlite', path: join(directory, 'store.db') }, model: { ...config.model, ...(firstStart ? { firstStart } : {}) }, server: { port: 0 }, packs: { directory: 'packs' } }, hooks: PACK_HOOKS, environment: {}, fetcher, log: () => undefined });
  await assert.rejects(start(), /MODEL_FIRST_START=adopt once/);
  for (const how of ['adopt', undefined]) {
    const server = await start(how);
    assert.deepEqual((await server.modules.modelLife.routes()).map(({ route, inService }) => [route, inService]), [['now', true], ['next', true]]);
    await server.stop();
  }
});
