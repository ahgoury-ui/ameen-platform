/** How long a line knows anything of a customer, what an answer is worth when the sign-in it was made for is over, and what a new conversation begins with. Decision 0124. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, personKey, tenantScope, withTenant, type TurnRequest } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { modelWorld } from './model-routes.js';
import { everything } from './personal-data-kit.js';
import { HOUR, SHOP, lines, said, type LinesOptions } from './whatsapp-kit.js';

const scope = tenantScope(SHOP);
const NUMBER = '971500000001';
const OTHER = '971500000002';
const ASKS = 'where is my order DS-20417';
const WAITS = /A message for you waits until you sign in/;

async function place(t: TestContext, options: LinesOptions = {}) {
  let raw: StoreAdapter | undefined;
  const world = await lines(t, { ...options, wrapStore: (store) => (raw = store) });
  /** The places of the channel that hold one of these. */
  const left = async (...names: readonly string[]): Promise<string[]> => [...await everything({ raw: (raw as unknown as StoreAdapter).storage }, scope)].filter(([where, text]) => where.startsWith('server.whatsapp') && names.some((name) => text.includes(name))).map(([where]) => where.split('/', 1)[0] as string);
  const { source } = world.server.modules.whatsapp;
  return { ...world, left, source, phone: world.simulator.phone(NUMBER), found: async (customer: string) => ((await source.collect(scope, customer)) as readonly unknown[]).length };
}

test('whoever goes on writing for days after a sign-in is not named on the line any longer than a request about them finds it; the same for somebody who never typed the digits', async (t) => {
  const { phone, write, enter, later, digitsOf, left, found, lineOf, source } = await place(t);
  await enter(phone, 'cust-1');
  assert.deepEqual([(await left('"cust-1"')).length, await found('cust-1')], [1, 1]);
  await write(phone, 'sign out');
  await digitsOf(String((await write(phone, ASKS)).at(-1)?.url), 'cust-2');
  assert.deepEqual([(await left('"cust-2"')).length, await found('cust-2')], [1, 1]);
  await later(HOUR / 4);
  await write(phone, 'hello');
  assert.deepEqual(await left('"cust-2"', 'cust-1'), [], 'digits are waited for ten minutes');
  await enter(phone, 'cust-1');
  for (let hours = 0; hours < 5 * 24; hours += 10) {
    await later(10 * HOUR);
    await write(phone, 'hello');
    assert.deepEqual(await left('"cust-1"', 'Demo Customer'), [], `after ${hours + 10} hours`);
  }
  // By then no way leads from the customer to the line, and there is nothing to be found at its end.
  assert.equal(await found('cust-1'), 0);
  assert.deepEqual(await left(personKey(cryptoRegistry, scope, 'cust-1')), []);
  // An erasure of the line takes the way there with it, also when its record says nothing of the customer any more.
  await enter(phone, 'cust-1');
  await later(2 * HOUR);
  await write(phone, 'hello');
  const line = await lineOf(NUMBER);
  assert.equal((await left(line.slice(-44))).includes('server.whatsapp.linked'), true);
  await source.erase?.(scope, line);
  assert.deepEqual(await left(line.slice(-44), personKey(cryptoRegistry, scope, 'cust-1')), []);
});

test('a line that never writes again loses the customer with its record, and the way there is not shorter than that', async (t) => {
  const { phone, enter, later, left, found } = await place(t);
  await enter(phone, 'cust-1');
  for (let hours = 0; hours < 60; hours += 4) {
    const named = (await left('"cust-1"')).length > 0;
    if (named) assert.equal(await found('cust-1'), 1, `after ${hours} hours`);
    assert.equal(named, hours < 48, `after ${hours} hours`);
    await later(4 * HOUR);
  }
  assert.deepEqual(await left(NUMBER, personKey(cryptoRegistry, scope, 'cust-1')), []);
});

test('an erasure of whoever had a number before leaves the way from the number to whoever has it now', async (t) => {
  const { write, lineOf, left, simulator, source } = await place(t);
  const phone = simulator.phone(OTHER, 'AE.before');
  await write(phone, 'hello');
  const before = await lineOf(OTHER);
  phone.userId = 'AE.after';
  await write(phone, 'hello');
  const after = await lineOf(OTHER);
  assert.notEqual(before, after);
  await source.erase?.(scope, before);
  assert.equal(await lineOf(OTHER), after);
  assert.deepEqual(await left(before.slice(-44)), []);
  await source.erase?.(scope, after);
  assert.notEqual(await lineOf(OTHER), after);
  assert.deepEqual(await left(after.slice(-44)), []);
});

test('an answer that waited for the provider until the sign-in was over is not sent to whoever holds the telephone then: they are told that something waits, and the customer is given it after they sign in, and nobody else', async (t) => {
  const { phone, simulator, write, enter, later, quiet, digitsOf } = await place(t);
  await enter(phone, 'cust-1');
  await later(59 * 60_000);
  const before = phone.received.length;
  // The provider takes nothing for a while: every try of the first round is refused.
  simulator.next(...[1, 2, 3, 4].map(() => ({ do: 'refuse', status: 500, code: 2 }) as const));
  await phone.say(ASKS);
  for (const end = Date.now() + 30_000; simulator.requests.filter(({ refused }) => refused === 2).length < 4; await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end);
  await later(5 * 60_000);
  await quiet();
  const told = phone.received.slice(before);
  assert.match(said(told), WAITS);
  assert.doesNotMatch(said(told), /DS-20417|out for delivery/);
  assert.equal(told.filter(({ url }) => url !== undefined).length, 1, 'with the way to sign in');
  assert.doesNotMatch(said(await write(phone, await digitsOf(String(told.at(-1)?.url), 'cust-2'))), /DS-20417|out for delivery/);
  await write(phone, 'sign out');
  await enter(phone, 'cust-1');
  assert.equal(phone.received.slice(before).filter(({ text }) => /out for delivery/.test(text)).length, 1);
});

test('a sign-in lasts one hour also when the token of the identity provider lasts longer, and no longer than a token that is shorter', async (t) => {
  let hours = 12;
  const world = await place(t, { inToken: () => ({ exp: Math.floor(Date.now() / 1000) + ahead / 1000 + hours * 3600 }) });
  let ahead = 0;
  const { phone, write, enter, later } = world;
  const wait = (ms: number): Promise<void> => ((ahead += ms), later(ms));
  await enter(phone, 'cust-1');
  await wait(50 * 60_000);
  assert.match(said(await write(phone, ASKS)), /out for delivery/);
  await wait(11 * 60_000);
  assert.doesNotMatch(said(await write(phone, ASKS)), /out for delivery/);
  hours = 0.25;
  await enter(phone, 'cust-1');
  await wait(16 * 60_000);
  assert.doesNotMatch(said(await write(phone, ASKS)), /out for delivery/);
});

test('after a day of silence another conversation begins: what they talk to is told again, and a question of the day before is answered by nothing', async (t) => {
  const { phone, write, press, later, server, lineOf } = await place(t);
  const sessionOf = async (): Promise<string> => String(((await server.modules.store.storage.kv.get(scope, 'server.whatsapp.people', (await lineOf(NUMBER)).slice(-44)))?.value as { readonly sessionId?: string }).sessionId);
  assert.match(said(await write(phone, 'hello')), /automated assistant/);
  const first = await sessionOf();
  await later(20 * HOUR);
  assert.doesNotMatch(said(await write(phone, 'hello')), /automated assistant/);
  assert.equal(await sessionOf(), first);
  await later(20 * HOUR);
  await write(phone, 'I want to speak to a person');
  await later(25 * HOUR);
  assert.match(said(await write(phone, 'hello')), /automated assistant/);
  assert.notEqual(await sessionOf(), first);
  assert.ok(press);
});

test('the name somebody signed in with is hidden from a model outside, and when it is not known whose name to hide no model is asked', async (t) => {
  const models = modelWorld(t);
  const seen: string[] = [];
  const answer = models.models['now-model'] as (asked: never) => string;
  models.models['now-model'] = (asked) => (seen.push(JSON.stringify(asked)), answer(asked as never));
  const { phone, write, enter, server, lineOf, tenant, later } = await place(t, { config: models.config, server: { fetcher: models.fetcher } });
  await enter(phone, 'cust-1');
  seen.length = 0;
  await write(phone, 'This is Demo Customer, what does the pink bicycle cost');
  assert.ok(seen.length > 0, 'a model was asked');
  assert.ok(seen.every((sent) => !/Demo Customer/.test(sent)), seen.join('\n').slice(0, 2000));
  const { nameOf } = server.modules.whatsapp;
  const request = async (id: string): Promise<TurnRequest> => ({ customer: { id }, channel: { kind: 'whatsapp', address: await lineOf(NUMBER) } }) as unknown as TurnRequest;
  const asked = async (id: string): Promise<string | undefined> => withTenant(tenant, async () => nameOf(scope, await request(id)));
  assert.equal(await asked('cust-1'), 'Demo Customer');
  assert.equal(await asked(await lineOf(NUMBER)), undefined);
  await assert.rejects(asked('cust-2'), /sign-in of this customer is over/);
  await later(HOUR);
  await assert.rejects(asked('cust-1'), /sign-in of this customer is over/);
});
