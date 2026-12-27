/** The way of a model into service when something around it fails, or when one tenant is louder than all others. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createManualClock, platformScope, type Tenant, type TenantId } from '@ameen/kernel';
import type { Fetcher } from '@ameen/model-gateway';
import { MemoryStore } from '@ameen/store';
import type { LedgerSigner } from '@ameen/trust';
import { reservedScope } from '../src/platform-log.js';
import { START, answers, ask, checked, inCanary, nodeOn, offline, passes, settle, signerOf, step, tenant, turn, withNext, type Node } from './lifecycle-kit.js';

const failsFar: Fetcher = async (url, init) => (url.startsWith('https://far') ? new Response('{}', { status: 503 }) : answers(url, init));
const away = async (): Promise<never> => {
  throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the key is away');
};
const stageOf = async ({ life }: Node, id: string) => (await life.list()).find((entry) => entry.id === id)?.stage;

test('a canary that does worse is taken back also while no report can be signed, and that it has none is known', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const entry = await inCanary(await withNext(store, { clock, signer }), clock);
  const unable: LedgerSigner = { ...signer, publicKeys: () => signer.publicKeys(), sign: away };
  const node = nodeOn(store, { clock, signer: unable, fetcher: failsFar });
  for (let i = 0; i < 300 && (await stageOf(node, entry.id)) === 'canary'; i += 1) {
    await ask(node, `s-${i}`, clock.now());
    await settle([node]);
  }
  assert.equal(await stageOf(node, entry.id), 'rolled_back');
  assert.ok(node.events.includes('rolled_back next') && node.events.includes('failed next'));
  // The same when the reports themselves cannot be written, and then the ledger says that there is none.
  const other = new MemoryStore({ clock });
  const second = await inCanary(await withNext(other, { clock, signer }), clock);
  const { documents } = other.storage;
  const storage = { ...other.storage, documents: { ...documents, get: documents.get.bind(documents), query: documents.query.bind(documents), delete: documents.delete.bind(documents), put: ((scope, collection, ...more) => (collection === 'models.reports' ? away() : documents.put(scope, collection, ...more))) as typeof documents.put } };
  const lame = nodeOn(other, { clock, signer, fetcher: failsFar, over: { storage } });
  for (let i = 0; i < 300 && (await stageOf(lame, second.id)) === 'canary'; i += 1) {
    await ask(lame, `s-${i}`, clock.now());
    await settle([lame]);
  }
  assert.equal(await stageOf(lame, second.id), 'rolled_back');
  const { records } = await lame.trust.ledger.read(platformScope(), { limit: 1000 });
  const last = records.map(({ body }) => body as { type?: string; data?: { report?: unknown; problems?: unknown[] } }).findLast(({ type }) => type === 'models.rolled_back');
  assert.deepEqual([last?.data?.report, last?.data?.problems?.length], [null, 1]);
});

test('what is judged on turns needs enough turns, and not only enough calls', async () => {
  const clock = createManualClock(START);
  const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf() });
  const entry = await inCanary(node, clock);
  for (let i = 0; i < 120; i += 1) await ask(node, `s-${i}`, clock.now());
  await settle([node]);
  const { canary, control } = await node.life.tallies(entry.id);
  assert.ok(canary.calls >= 20 && control.calls >= 20 && canary.turns === 0);
  await assert.rejects(node.life.advance(entry.id, 'promoted', offline(entry), step), /0 turns of the canary/);
});

test('a shadow that decides something else each time goes no further', async () => {
  const clock = createManualClock(START);
  const silent: Fetcher = async (url, init) => (url.startsWith('https://far') ? new Response(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 6, completion_tokens: 1 } })) : answers(url, init));
  const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf(), fetcher: silent });
  const entry = await checked(node);
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  for (let i = 0; i < 25; i += 1) {
    await ask(node, `s-${i}`, clock.now());
    await settle([node]);
  }
  const { shadow } = await node.life.tallies(entry.id);
  assert.deepEqual([shadow.calls, shadow.failed, shadow.agreed], [25, 0, 0]);
  await assert.rejects(node.life.advance(entry.id, 'canary', offline(entry), step), /agreed: 0 of 25/);
});

test('a canary whose answers are empty is taken back', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const entry = await inCanary(await withNext(store, { clock, signer }), clock);
  const silent: Fetcher = async (url, init) => (url.startsWith('https://far') ? new Response(JSON.stringify({ choices: [{ message: { content: ' ' }, finish_reason: 'content_filter' }], usage: { prompt_tokens: 6, completion_tokens: 1 } })) : answers(url, init));
  const node = nodeOn(store, { clock, signer, fetcher: silent });
  for (let i = 0; i < 300 && (await stageOf(node, entry.id)) === 'canary'; i += 1) {
    await ask(node, `s-${i}`, clock.now());
    await settle([node]);
  }
  const after = (await node.life.list()).find(({ id }) => id === entry.id);
  assert.deepEqual([after?.stage, after?.reason], ['rolled_back', 'regression in empty']);
});

test('while the report of a trial cannot be checked, the trial rests and the model in service answers', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  await inCanary(await withNext(store, { clock, signer }), clock);
  let gone = true;
  let looked = 0;
  const node = nodeOn(store, { clock, signer: { ...signer, sign: (bytes) => signer.sign(bytes), publicKeys: () => ((looked += 1), gone ? away() : signer.publicKeys()) } });
  const routes = async (): Promise<string[]> => [...new Set(await Promise.all(Array.from({ length: 40 }, (_, i) => ask(node, `s-${i}`, clock.now()))))].sort();
  assert.deepEqual(await routes(), ['now']);
  assert.ok(looked <= 2, `the key was asked for ${looked} times: a customer waits for each`);
  assert.ok(node.events.includes('failed next'));
  gone = false;
  clock.advance(60_000);
  assert.deepEqual(await routes(), ['next', 'now']);
});

test('one tenant alone carries no model to the next stage where there are others, and can still send one back', async () => {
  const clock = createManualClock(START);
  const tenants: Tenant[] = ['demo-shop', 'demo-bank', 'demo-hotel', 'demo-clinic'].map((id) => ({ ...tenant, id: id as TenantId }));
  const [loud, ...others] = tenants as [Tenant, ...Tenant[]];
  const over = { tenants: async () => tenants };
  const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf(), over });
  const entry = await checked(node);
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  const shown = async (who: Tenant, from: number, count: number): Promise<void> => {
    for (let i = from; i < from + count; i += 1) {
      await turn(node, `s-${i}`, clock.now(), who);
      await settle([node]);
    }
  };
  await shown(loud, 0, 60);
  await assert.rejects(node.life.advance(entry.id, 'canary', offline(entry), step), /7 shadow calls were counted, and 20 are needed.*no tenant for more than/);
  for (const who of others) await shown(who, 0, 10);
  clock.advance(1000);
  await node.life.advance(entry.id, 'canary', offline(entry), step);
  await shown(loud, 100, 200);
  await assert.rejects(node.life.advance(entry.id, 'promoted', offline(entry), step), /no tenant for more than/);
  for (const who of others) await shown(who, 100, 60);
  assert.deepEqual(await node.life.wanting(entry.id, 'promoted'), []);
  for (let i = 500; i < 900 && (await stageOf(node, entry.id)) === 'canary'; i += 1) {
    await turn(node, `s-${i}`, clock.now(), loud, (route) => (route === 'next' ? 'none' : 'performed'));
    await settle([node]);
  }
  assert.equal(await stageOf(node, entry.id), 'rolled_back');
});

test('a store without an inventory brings no model into service by itself, unless somebody says so and the ledger knows of none', async () => {
  const clock = createManualClock(START);
  const signer = signerOf();
  const fresh = (): MemoryStore => new MemoryStore({ clock });
  const start = (store: MemoryStore, firstStart: 'adopt' | 'empty' | 'refuse') => {
    const node = nodeOn(store, { clock, signer, over: { firstStart } });
    return { node, open: () => node.life.open() };
  };
  const unsaid = start(fresh(), 'refuse');
  await assert.rejects(unsaid.open(), /MODEL_FIRST_START=adopt once/);
  assert.deepEqual(await unsaid.node.life.list(), []);
  await assert.rejects(ask(unsaid.node, 's', clock.now()));

  const store = fresh();
  await start(store, 'adopt').open();
  const { node } = start(store, 'refuse');
  await node.life.open();
  const next = (await node.life.list()).find(({ route }) => route === 'next');
  await node.life.takeBack(next?.id ?? '', step);
  // The inventory is lost and the ledger is not: what was taken back does not serve again, whatever the setting says.
  const { documents } = store.storage;
  await documents.delete(reservedScope(platformScope()), 'models.inventory', 'current');
  for (const how of ['adopt', 'refuse'] as const) await assert.rejects(start(store, how).open(), /the ledger tells of models/);
  const again = start(store, 'empty');
  await again.open();
  assert.deepEqual(await again.node.life.list(), []);
  await assert.rejects(ask(again.node, 's', clock.now()), { code: 'unavailable' });
  // And from there an examined model comes in.
  const named = await again.node.life.register('now', undefined, step);
  const entry = await again.node.life.check(named.id, passes, step);
  await again.node.life.advance(entry.id, 'promoted', offline(entry), step);
  assert.equal(await ask(again.node, 's', clock.now()), 'now');
});

test('two nodes that start at once on a new store begin one inventory', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const nodes = [nodeOn(store, { clock, signer }), nodeOn(store, { clock, signer }), nodeOn(store, { clock, signer })];
  await Promise.all(nodes.map(({ life }) => life.open()));
  assert.deepEqual((await (nodes[0] as Node).life.list()).map(({ route, stage }) => [route, stage]), [['now', 'adopted'], ['next', 'adopted']]);
});
