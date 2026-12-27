/** While a model is brought in: only routes in service serve, samples are told, and a shadow touches neither the customer, nor the tenant's account, nor any tool. */
import { ErrorCodes, cryptoRegistry, tenantScope, type ModelRequest } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprintOf, loadGatewayConfig, onlyRoute, type CallNote, type Rollout, type RolloutView } from '../src/index.js';
import { SHOP, chat, configOf, json, refuses, settle, tenantOf, world } from './fakes.js';

const PLATFORM = 'demo-platform';
const routes = [
  { id: 'now', provider: 'near', model: 'now-model', tier: 'large', price: { input: '10', output: '30' } },
  { id: 'next', provider: 'far', model: 'next-model', tier: 'large', price: { input: '10', output: '30' } },
];
const config = configOf({ routes, tasks: { compose: ['large'], classify: ['large'] } });
const plain: RolloutView = { serving: (list) => list.filter((id) => id === 'now') };
const inShadow: RolloutView = { ...plain, shadow: { rollout: 'r1', route: 'next', beside: 'now', account: tenantScope(PLATFORM), daily: { tokens: 1_000_000 } } };

function watched(view: RolloutView | (() => Promise<never>)): { readonly rollout: Rollout; readonly notes: CallNote[] } {
  const notes: CallNote[] = [];
  return { notes, rollout: { view: typeof view === 'function' ? view : async () => view, note: (note) => void notes.push(note) } };
}
const isNext = ({ url }: { url: string }): boolean => url.startsWith('https://far');

test('a route that is not in service serves nothing, not even as a fallback', async () => {
  const w = world({ config, rollout: watched(plain).rollout, answer: () => json({}, 503) });
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'provider_unavailable');
  assert.deepEqual(w.net.sent.map(isNext), [false]);
  const none = world({ config, rollout: watched({ serving: () => [] }).rollout });
  await refuses(none.ask(), ErrorCodes.UNAVAILABLE, 'no_route_in_service');
  assert.equal(none.net.sent.length, 0);
  assert.deepEqual(none.ledger.entries[0]?.data['rejected'], routes.map(({ id }) => ({ route: id, reason: 'not_in_service' })));
});

test('when it cannot be known what is in service, the call is refused', async () => {
  const w = world({ config, rollout: watched(async () => Promise.reject(new Error('store'))).rollout });
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'routes_in_service_unknown');
  assert.equal(w.net.sent.length, 0);
});

test('a sample is told with what became of the route it is about, also when another route then served', async () => {
  const view: RolloutView = { serving: () => ['next', 'now'], sample: { rollout: 'r1', arm: 'canary', route: 'next' } };
  const good = watched(view);
  assert.equal((await world({ config, rollout: good.rollout }).ask()).route.modelRef, 'next');
  assert.deepEqual(good.notes, [{ rollout: 'r1', arm: 'canary', tenant: SHOP, failed: false, latencyMs: 0, empty: false }]);
  const bad = watched(view);
  const answer = (sent: { url: string }) => (isNext(sent) ? json({}, 503) : json(chat('from now')));
  assert.equal((await world({ config, rollout: bad.rollout, answer }).ask()).content, 'from now');
  assert.deepEqual(bad.notes.map(({ failed }) => failed), [true]);
  const lost = watched(view);
  await assert.rejects(world({ config, rollout: lost.rollout, answer: () => json({}, 503) }).ask());
  assert.deepEqual(lost.notes.map(({ failed }) => failed), [true]);
  // A budget that ran out says nothing about the model.
  const poor = watched(view);
  await assert.rejects(world({ config: configOf({ routes, tasks: { compose: ['large'] }, defaults: { allowedRoutes: '*', budgets: { daily: { tokens: 1 } } } }), rollout: poor.rollout }).ask());
  assert.deepEqual(poor.notes, []);
});

test('a shadow call: the customer has the answer before it is asked, and pays nothing for it', async () => {
  const watch = watched(inShadow);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const answer = async (sent: { url: string }) => (isNext(sent) ? (await held, json(chat('something else'))) : json(chat('Hi there')));
  const w = world({ config, rollout: watch.rollout, answer });
  const served = await w.ask();
  assert.deepEqual([served.content, served.route.modelRef], ['Hi there', 'now']);
  assert.equal(w.net.sent.filter(isNext).length, 0, 'nothing was sent to it before the answer was given');
  await settle();
  assert.equal(w.net.sent.filter(isNext).length, 1);
  assert.equal(watch.notes.length, 0);
  release();
  await w.gateway.settled();
  assert.deepEqual(watch.notes, [{ rollout: 'r1', arm: 'shadow', tenant: SHOP, failed: false, latencyMs: 0, empty: false, agreed: true }]);
  // The tenant's ledger of use and budget hold one call; the other stands in the platform's.
  assert.deepEqual(w.usage().map(({ route }) => route), ['now']);
  assert.deepEqual(w.usage(PLATFORM).map(({ route, trace }) => [route, trace]), [['next', { shadow: 'r1' }]]);
  assert.equal((await w.as((scope) => w.gateway.spent(scope))).day.tokens, 15);
  assert.doesNotMatch(JSON.stringify([...w.storage.streams]), /something else|Hi there|Hello/);
});

test('an answer that says and decides nothing is told as such, and a form filled in is not', async () => {
  const view: RolloutView = { serving: () => ['next', 'now'], sample: { rollout: 'r1', arm: 'canary', route: 'next' } };
  const said = async (body: object, over: Partial<ModelRequest> = {}): Promise<boolean | undefined> => {
    const watch = watched(view);
    await world({ config, rollout: watch.rollout, answer: () => json(body) }).ask(over);
    return watch.notes[0]?.empty;
  };
  const body = (content: string, finish = 'stop') => ({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  assert.equal(await said(body('  ')), true);
  assert.equal(await said(body('a word', 'content_filter')), true, 'held back by its provider');
  assert.equal(await said(body('a word')), false);
  assert.equal(await said(body('{"a":1}'), { output: { name: 'form', schema: { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false } } }), false);
});

test('a shadow call that fails leaves nothing of what was asked or answered anywhere, also when the provider says it back', async () => {
  const watch = watched(inShadow);
  const SECRET = 'my landlord is Omar Sample';
  const echo = (sent: { url: string; init: { body?: unknown } }) => (isNext(sent) ? json({ error: { message: `refused: ${String(sent.init.body)}` } }, 400) : json(chat('Hi there')));
  const w = world({ config, rollout: watch.rollout, answer: echo as never });
  await w.ask({ messages: [{ role: 'user', content: SECRET }] });
  await w.gateway.settled();
  assert.deepEqual(watch.notes.map(({ arm, failed }) => [arm, failed]), [['shadow', true]]);
  const left = JSON.stringify([watch.notes, w.ledger.entries, [...w.storage.streams], w.usage(PLATFORM)]);
  assert.match(left, /shadow/);
  assert.doesNotMatch(left, /landlord|Omar|refused:|Hi there/);
});

test('a shadow call has an end to what it may use, and then nothing more is sent', async () => {
  const watch = watched({ ...inShadow, shadow: { ...(inShadow.shadow as NonNullable<RolloutView['shadow']>), daily: { tokens: 20 } } });
  const w = world({ config, rollout: watch.rollout });
  assert.equal((await w.ask({ maxOutputTokens: 5 })).content, 'Hi there');
  await w.gateway.settled();
  assert.deepEqual([w.net.sent.filter(isNext).length, watch.notes.length], [0, 0]);
});

test('a shadow call runs no tool, and is compared by what the models decided', async () => {
  const tools: ModelRequest['tools'] = [{ name: 'orders.track', description: 'Track.', parameters: { type: 'object', properties: {}, additionalProperties: false } }];
  const calling = (name: string) => json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  const watch = watched(inShadow);
  const w = world({ config, rollout: watch.rollout, answer: (sent) => (isNext(sent) ? json(chat('no tool needed')) : calling('orders_track')) });
  assert.deepEqual((await w.ask({ tools })).toolCalls.map(({ name }) => name), ['orders.track']);
  await w.gateway.settled();
  assert.deepEqual(watch.notes.map(({ arm, agreed }) => [arm, agreed]), [['shadow', false]]);
  assert.equal(w.net.sent.length, 2, 'one call to each model and nothing after it');
});

test('a shadow call goes only where the tenant\'s own calls may go, and never with personal data', async () => {
  const watch = watched(inShadow);
  const w = world({ config, rollout: watch.rollout });
  await w.ask({}, tenantOf(SHOP, { residency: { restrict: true, home: 'home-1', allowed: [] } }));
  await w.gateway.settled();
  assert.equal(w.net.sent.filter(isNext).length, 0);
  // This tenant said its own model may see it. That was not said of a model on trial.
  await w.ask({ messages: [{ role: 'user', content: 'I am Omar Sample, omar@sample.example' }], personalValues: ['Omar Sample'] }, tenantOf(SHOP, { privacy: { anonymiseModelInput: false } }));
  await w.gateway.settled();
  const [now, next] = [w.net.sent.find((sent, index) => index > 0 && !isNext(sent)), w.net.sent.find(isNext)];
  assert.match(now?.init.body ?? '', /Omar Sample/);
  assert.doesNotMatch(next?.init.body ?? '', /Omar|sample\.example/);
});

test('a fingerprint changes with anything that makes it another model, and with nothing else', () => {
  const of = (input: Record<string, unknown>, id = 'next') => fingerprintOf(configOf(input), id, cryptoRegistry);
  const base = of({ routes, tasks: { compose: ['large'] } });
  assert.match(base ?? '', /^sha-256:/);
  const changed = (more: Record<string, unknown>) => of({ routes: [routes[0], { ...routes[1], ...more }], tasks: { compose: ['large'] } });
  assert.equal(changed({ price: { input: '1', output: '1' } }), base);
  for (const more of [{ model: 'other-model' }, { provider: 'near' }, { maxOutputTokens: 7 }, { features: { temperature: false } }, { region: 'elsewhere' }]) assert.notEqual(changed(more), base, JSON.stringify(more));
  const at = (far: Record<string, unknown>) => of({ routes, tasks: { compose: ['large'] }, providers: { near: { kind: 'openai-compatible', endpoint: 'https://near.example/v1', region: 'home-1', credentialRef: 'env:NEAR_KEY' }, far: { kind: 'openai-compatible', endpoint: 'https://far.example/v1', region: 'abroad-1', credentialRef: 'env:FAR_KEY', ...far } } });
  assert.equal(at({ credentialRef: 'env:OTHER' }), base);
  assert.notEqual(at({ endpoint: 'https://elsewhere.example/v1' }), base);
  assert.equal(fingerprintOf(config, 'nobody', cryptoRegistry), undefined);
});

test('a configuration for examining one model has no other to answer in its place', () => {
  const alone = onlyRoute(config, 'next');
  assert.deepEqual(alone?.routes.map(({ id }) => id), ['next']);
  assert.ok(alone && fingerprintOf(alone, 'next', cryptoRegistry) === fingerprintOf(config, 'next', cryptoRegistry));
  assert.equal(onlyRoute(configOf(), 'vectors'), undefined);
});

test('settings of a rollout are checked, and nothing is concluded from a handful of samples', () => {
  const load = (rollout: unknown) => loadGatewayConfig({ providers: { mock: { kind: 'mock' } }, routes: [{ id: 'mock', provider: 'mock', model: 'mock', tier: 'small' }], tasks: { classify: ['small'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited' }, rollout }).rollout;
  assert.deepEqual(load(undefined).canary, { share: 0.05, minSamples: 100, slowMs: 8000, margins: { failed: 0.05, slow: 0.1, empty: 0.05, unplaced: 0.1, ungrounded: 0.05 } });
  assert.deepEqual([load(undefined).minTenants, load(undefined).shadow.minAgreed], [3, 0.7]);
  assert.throws(() => load({ minTenants: 0 }), /rollout\.minTenants/);
  assert.throws(() => load({ canary: { minSamples: 3 } }), /rollout\.canary\.minSamples/);
  assert.throws(() => load({ canary: { share: 0.8 } }), /rollout\.canary\.share/);
  assert.throws(() => load({ canary: { margins: { other: 1 } } }), /rollout\.canary\.margins\.other/);
});
