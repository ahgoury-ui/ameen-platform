/** The effect of a change of rules on past requests, over the admin API of a running platform. Decision 0121. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { tenantScope, type JsonObject, type StoragePort } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { connectSystem, journeys, prepareSystem, talkAsCustomer } from '../lib/connect-journey.mjs';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { connectWorld } from './connect-world.js';
import { everything } from './personal-data-kit.js';
import { ROOT } from './server-helpers.js';

const [SHOP, HOTEL] = ['demo-shop', 'demo-hotel'];
const HOUR = 3_600_000;
const RULES = JSON.parse(readFileSync(join(ROOT, 'packs/generic/rules.json'), 'utf8')) as JsonObject & { rules: JsonObject[]; limits: JsonObject[] };
/** No order is tracked any more, and everything else is as it was. */
const CLOSED = { id: 'no-tracking', when: { field: 'action.id', op: 'eq', value: 'orders.track_order' }, effect: 'deny' };
const rules = (version: string, ...first: JsonObject[]): JsonObject => ({ ...RULES, version, rules: [...first, ...RULES.rules] });

interface Past extends AdminWorld {
  readonly raw: StoragePort;
  wait(ms: number): void;
  before(run: Before | undefined): void;
  /** Says each of these as one customer, and waits until what is remembered of it is written. */
  talk(tenant: string, customer: string, ...texts: string[]): Promise<void>;
  /** Stores a rule set and asks for it. Returns the change. */
  propose(content: JsonObject): Promise<string>;
  effectOf(change: string, who?: string): Promise<any>;
  /** The answer to an approval, and the reason when it is refused. */
  approve(change: string): Promise<string>;
}

async function past(t: TestContext): Promise<Past> {
  let ahead = 0;
  let run: Before | undefined;
  let raw: StoreAdapter | undefined;
  const between = watched((call, args) => run?.(call, args));
  const world = await adminWorld(t, { tenants: ['demo-shop', 'demo-hotel'], claims: () => ({ iat: Math.floor((Date.now() + ahead) / 1000), exp: Math.floor((Date.now() + ahead) / 1000) + 600 }), server: { clock: { now: () => Date.now() + ahead }, wrapStore: (store) => between((raw = store)) } });
  const { ok, ask } = world;
  return {
    ...world, raw: (raw as unknown as StoreAdapter).storage, wait: (ms) => void (ahead += ms), before: (next) => void (run = next),
    async talk(tenant, customer, ...texts) {
      const token = world.token(tenant, customer);
      const session = await world.session(tenant, token);
      for (const text of texts) assert.equal((await world.say(tenant, session, text, { token })).status, 200);
      await world.server.modules.facts.settled();
    },
    async propose(content) {
      await ok(SHOP, 'demo-risk', '/policies', { body: { content } });
      return (await ok(SHOP, 'demo-risk', `/policies/${String(content['version'])}/changes`, { body: { reason: 'for the test' } })).change.id as string;
    },
    effectOf: async (change, who = 'demo-admin') => (await ok(SHOP, who, `/changes/${change}`)).effect,
    async approve(change) {
      const { status, json } = await ask(SHOP, 'demo-admin', `/changes/${change}/decision`, { body: { approve: true } });
      return status === 200 ? json.change.status : json.error.reason ?? json.error.code;
    },
  };
}
const make = async (world: Past, change: string, who = 'demo-admin'): Promise<any> => (await world.ok(SHOP, who, `/changes/${change}/effect`, { body: {} })).effect;

test('nobody approves rules that replace others before their effect on past requests was made, and the approver sees it with the change', async (t) => {
  const world = await past(t);
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?', 'where is my order DS-20417?', 'cancel order DS-20417', 'yes');
  const change = await world.propose(rules('closed', CLOSED));
  assert.deepEqual(await world.effectOf(change), { state: 'missing' });
  assert.equal(await world.approve(change), 'effect_missing');
  const effect = await make(world, change);
  assert.deepEqual([effect.requests, effect.same, effect.different.total, effect.unknown.total, effect.notLooked], [3, 1, 2, 0, 0], 'the yes to a question is no request of its own');
  const [{ before, after, count }] = effect.different.groups;
  assert.deepEqual([before.effect, before.by, after.effect, after.by, count], ['allow', ['known-actions'], 'deny', ['no-tracking'], 2]);
  assert.deepEqual([effect.period.days, effect.period.cut, effect.active.version, effect.proposed.version, effect.madeBy.id], [30, undefined, 'generic-1', 'closed', 'demo-admin']);
  for (const who of ['demo-admin', 'demo-risk', 'demo-auditor']) assert.deepEqual(await world.effectOf(change, who), { state: 'made', effect }, who);
  assert.equal(await world.approve(change), 'approved');
  await world.ok(SHOP, 'demo-risk', `/changes/${change}/apply`, { body: {} });
  // The rules do what was said of them.
  const token = world.token(SHOP, 'cust-1');
  const asked = await world.say(SHOP, await world.session(SHOP, token), 'where is my order DS-20417?', { token });
  assert.doesNotMatch(asked.json.text, /no-tracking|effect/);
  assert.deepEqual((await world.outcomes(SHOP, 'orders.track_order')).slice(-1), ['refused']);
});

test('an effect belongs to these proposed rules and to the rules in force, for a day', async (t) => {
  const world = await past(t);
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  const [one, other] = [await world.propose(rules('one', CLOSED)), await world.propose(rules('other', { ...CLOSED, effect: 'escalate' }))];
  await make(world, one);
  assert.equal(await world.approve(other), 'effect_missing', 'the effect of other rules is none of these');
  await make(world, other);
  world.wait(25 * HOUR);
  assert.equal(await world.approve(other), 'effect_missing', 'the past of yesterday');
  await make(world, one);
  await make(world, other);
  await world.decide(SHOP, 'demo-risk', 'demo-admin', other);
  assert.deepEqual(await world.effectOf(one), { state: 'missing' }, 'the rules in force are others now');
  assert.equal(await world.approve(one), 'effect_missing');
  assert.equal((await make(world, one)).different.groups[0].before.effect, 'escalate');
  assert.equal(await world.approve(one), 'approved');
});

test('an approval rests on the usual period, or on all there is: a shorter one is a look, does not count and takes nothing away', async (t) => {
  const world = await past(t);
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  world.wait(10 * 24 * HOUR);
  const change = await world.propose(rules('closed', CLOSED));
  const over = async (days: number): Promise<any> => (await world.ok(SHOP, 'demo-risk', `/changes/${change}/effect`, { body: { days } })).effect;
  const look = await over(1);
  assert.deepEqual([look.requests, look.forApproval], [0, false], 'a day in which nothing happened');
  assert.deepEqual(await world.effectOf(change), { state: 'missing' });
  assert.equal(await world.approve(change), 'effect_missing');
  const whole = await over(30);
  assert.deepEqual([whole.different.total, whole.forApproval], [1, true]);
  await over(1);
  assert.deepEqual(await world.effectOf(change), { state: 'made', effect: whole }, 'a later look does not take its place');
  // Eleven days are all there is, so they are enough.
  const next = await world.propose(rules('closed-2', CLOSED));
  assert.equal((await world.ok(SHOP, 'demo-risk', `/changes/${next}/effect`, { body: { days: 11 } })).effect.forApproval, true);
  assert.equal(await world.approve(next), 'approved');
});

test('what cannot be told is counted for itself, with the reason, and never as the same', async (t) => {
  const world = await past(t);
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?', 'where is my order DS-20417?', 'cancel order DS-20417');
  const { effect } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: rules('by-number', { ...CLOSED, when: { field: 'args.order', op: 'eq', value: 'DS-20417' } }) } });
  assert.deepEqual([effect.requests, effect.same, effect.different.total, effect.unknown], [3, 0, 0, { total: 3, facts: 0, argument: 3, limit: 0, fields: ['args.order'] }]);
  // The memory of one of them is gone. Its receipt is there.
  const scope = tenantScope(SHOP);
  const [kept] = (await world.raw.kv.list(scope, 'policy.facts', { limit: 10 })).items;
  await world.raw.kv.delete(scope, 'policy.facts', kept!.key);
  const { effect: less } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: rules('closed', CLOSED) } });
  assert.deepEqual([less.requests, less.unknown.total, less.unknown.facts, less.same + less.different.total], [3, 1, 1, 2]);
});

test('a memory that cannot be kept holds up no customer, and the effect says that it is missing', async (t) => {
  const world = await past(t);
  world.before((call, args) => {
    if (call === 'kv.set' && args[1] === 'policy.facts') throw new Error('no room');
  });
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  world.before(undefined);
  assert.deepEqual(await world.outcomes(SHOP, 'orders.track_order'), ['executed']);
  const { effect } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: rules('closed', CLOSED) } });
  assert.deepEqual([effect.requests, effect.unknown.facts, effect.same], [1, 1, 0]);
});

test('the history of another tenant is in no effect, and an erased customer is a request nothing can be told of', async (t) => {
  const world = await past(t);
  await world.talk(HOTEL, 'cust-1', 'where is my booking?', 'where is my booking?', 'what are your opening hours?');
  const lonely = await world.propose(rules('closed', CLOSED));
  assert.deepEqual(await world.effectOf(lonely), { state: 'no_history' }, 'what happened at the hotel is not the history of the shop');
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  await world.talk(SHOP, 'cust-2', 'where is my order DS-20417?');
  const { effect } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: rules('closed', CLOSED) } });
  assert.deepEqual([effect.requests, effect.different.total], [2, 2]);
  assert.deepEqual([...new Set(effect.samples.map(({ action }: any) => action))], ['orders.track_order']);

  const { request } = await world.ok(SHOP, 'demo-privacy', '/data-requests', { body: { subjectId: 'cust-1', type: 'erasure', channel: 'web' } });
  await world.ok(SHOP, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} });
  const after = (await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: rules('closed', CLOSED) } })).effect;
  assert.deepEqual([after.requests, after.different.total, after.unknown.facts], [2, 1, 1]);
});

test('making an effect leaves nothing behind but the effect and its record: no counter, no receipt, no message, no call', async (t) => {
  const world = await past(t);
  // A limit that has something to count, in both rule sets.
  const limited = { ...rules('few', CLOSED), limits: [{ ...RULES.limits[0], actions: ['orders.*'], maxCount: 1 }] };
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?', 'cancel order DS-20417', 'yes');
  const scopes = [tenantScope(SHOP), tenantScope(HOTEL)] as const;
  const state = async (): Promise<Map<string, string>> => new Map((await Promise.all(scopes.map((scope) => everything(world, scope)))).flatMap((one, index) => [...one].map(([place, text]) => [`${index} ${place}`, text] as const)));
  const [before, records] = [await state(), await world.ledger(SHOP)];
  const written = new Set<string>();
  world.before((call, args) => {
    if (/\.(set|put|append|delete|add|update|increment|remove|enqueue|compareAndSet)/.test(call)) written.add(`${call} ${String(args[1])}`);
  });
  const { effect } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content: limited } });
  world.before(undefined);
  assert.equal(effect.requests, 2);
  const after = await state();
  const changed = [...after].filter(([place, text]) => before.get(place) !== text).map(([place]) => place.replace(/\/.*$/, ''));
  // Every request of staff is counted against their own limit, this one too.
  assert.deepEqual([...new Set(changed)].filter((place) => !/^0 (trust\.ledger|policy\.effects|server\.rate)$/.test(place)), [], [...written].join(', '));
  assert.deepEqual([...before.keys()].filter((place) => !after.has(place)), []);
  const more = (await world.ledger(SHOP)).slice(records.length);
  assert.deepEqual(more.map(({ type }) => type), ['policy.effect.made']);
  assert.deepEqual([more[0]?.data['requests'], JSON.stringify(more).includes('cust-1')], [2, false]);
});

test('without a history rules are approved without an effect, and the ledger says so', async (t) => {
  const world = await past(t);
  const change = await world.propose(rules('early', CLOSED));
  assert.deepEqual(await world.effectOf(change), { state: 'no_history' });
  assert.equal(await world.approve(change), 'approved');
  const [record, ...others] = await world.ledger(SHOP, 'policy.effect.no_history');
  assert.deepEqual([(record?.data['proposed'] as JsonObject)['version'], record?.data['approval'], others.length], ['early', 'asked_for', 0]);
});

test('an approval that does not come to stand is on the ledger as asked for, and not as given', async (t) => {
  const world = await past(t);
  const change = await world.propose(rules('early', CLOSED));
  world.before((call, args) => {
    if (call === 'documents.put' && args[1] === 'policy.changes') throw new Error('no room');
  });
  await world.approve(change);
  world.before(undefined);
  assert.equal((await world.ok(SHOP, 'demo-admin', `/changes/${change}`)).change.status, 'pending');
  const [record] = await world.ledger(SHOP, 'policy.effect.no_history');
  assert.equal(record?.data['approval'], 'asked_for');
  assert.equal(await world.approve(change), 'approved');
});

test('rules that come in a bundle need their effect too, and it is shown there', async (t) => {
  const world = await past(t);
  const { ok } = world;
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  const { bundle } = await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} });
  await world.decide(SHOP, 'demo-risk', 'demo-admin', await world.propose(rules('closed', CLOSED)));
  const { digest } = await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle } });
  const { change } = await ok(SHOP, 'demo-admin', '/bundle/changes', { body: { digest, reason: 'back' } });
  const decision = { body: { approve: true } };
  assert.equal((await ok(SHOP, 'demo-admin-2', `/changes/${change.id}`)).effect.state, 'missing');
  assert.equal((await world.ask(SHOP, 'demo-admin-2', `/changes/${change.id}/decision`, decision)).json.error.reason, 'effect_missing');
  const { effect } = await ok(SHOP, 'demo-admin-2', `/changes/${change.id}/effect`, { body: {} });
  assert.deepEqual([effect.different.groups[0].before.effect, effect.different.groups[0].after.effect], ['deny', 'allow']);
  await ok(SHOP, 'demo-admin-2', `/changes/${change.id}/decision`, decision);
});

test('a system that is connected where customers were served before brings rules, and their effect is asked for too', async (t) => {
  const world = await connectWorld(t);
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const { openapi, tools } = journeys(world.systems);
  await connectSystem({ admin, second }, openapi, 'generic');
  await talkAsCustomer(world.customer('cust-1'), openapi, 'before');
  await world.server.modules.facts.settled();
  const { at, version } = await prepareSystem(admin, tools, 'generic');
  const { change } = await admin(`${at}/changes`, { version, reason: 'one more' });
  assert.equal((await second(`/changes/${change.id}`)).effect.state, 'missing');
  await assert.rejects(second(`/changes/${change.id}/decision`, { approve: true }), /effect_missing/);
  const { effect } = await second(`/changes/${change.id}/effect`, {});
  assert.ok(effect.requests > 0 && effect.same === effect.requests, JSON.stringify(effect));
  assert.equal((await second(`/changes/${change.id}/decision`, { approve: true })).change.status, 'approved');
  assert.equal((await admin(`/changes/${change.id}/apply`, {})).change.status, 'applied');
});

test('the name that is proposed for new rules is one that is free, also after others were stored and not put in force', async (t) => {
  const world = await past(t);
  const start = async (): Promise<JsonObject> => (await world.ok(SHOP, 'demo-risk', '/policy-start')).start;
  const names: unknown[] = [];
  for (const id of ['one', 'two', 'three']) {
    const content = await start();
    names.push(content['version']);
    await world.ok(SHOP, 'demo-risk', '/policies', { body: { content: { ...content, rules: [{ ...CLOSED, id }, ...RULES.rules] } } });
  }
  assert.deepEqual(names, [names[0], `${String(names[0])}-2`, `${String(names[0])}-3`]);
});

test('an effect has its bounds: a period, one at a time for a tenant, and rules that are rules', async (t) => {
  const world = await past(t);
  await world.talk(SHOP, 'cust-1', 'where is my order DS-20417?');
  const content = rules('closed', CLOSED);
  for (const days of [0, 91]) assert.equal((await world.ask(SHOP, 'demo-risk', '/policies/effect', { body: { content, days } })).status, 400);
  assert.equal((await world.ask(SHOP, 'demo-risk', '/policies/effect', { body: { content: { ...content, rules: [{ id: 'x' }] } } })).status, 400);
  // The first of two is held where it reads what is remembered.
  let [begun, goOn] = [() => {}, () => {}];
  const [reached, held] = [new Promise<void>((resolve) => (begun = resolve)), new Promise<void>((resolve) => (goOn = resolve))];
  world.before((call, args) => (call.startsWith('kv.') && args[1] === 'policy.facts' ? (begun(), held) : undefined));
  const first = world.ask(SHOP, 'demo-risk', '/policies/effect', { body: { content } });
  await reached;
  assert.equal((await world.ask(SHOP, 'demo-admin', '/policies/effect', { body: { content } })).status, 429);
  world.before(undefined);
  goOn();
  assert.equal((await first).status, 200);
  world.wait(8 * 24 * HOUR);
  const { effect } = await world.ok(SHOP, 'demo-risk', '/policies/effect', { body: { content, days: 7 } });
  assert.equal(effect.requests, 0, 'eight days ago is not in the last seven');
  const { issues } = await world.ok(SHOP, 'demo-risk', '/policies/check', { body: { content: { ...content, rules: [{ ...CLOSED, effect: 'perhaps' }] } } });
  assert.ok(issues.some(({ path }: any) => path.startsWith('$.rules[0]')), JSON.stringify(issues));
});
