/** A trial that stands still, or whose end nobody was told of: it is known, and there is a way out. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManualClock, platformScope, type Tenant, type TenantId } from '@ameen/kernel';
import type { Fetcher } from '@ameen/model-gateway';
import { MemoryStore, type StoreAdapter } from '@ameen/store';
import { START, answers, ask, checked, configOf, inCanary, nodeOn, offline, settle, signerOf, step, tenant, turn, withNext, type Node } from './lifecycle-kit.js';

const DAY = 86_400_000;
const failsFar: Fetcher = async (url, init) => (url.startsWith('https://far') ? new Response('{}', { status: 503 }) : answers(url, init));
const entryOf = async ({ life }: Node, id: string) => (await life.list()).find((entry) => entry.id === id);
const toldOf = async ({ trust }: Node, wanted: string) => (await trust.ledger.read(platformScope(), { limit: 1000 })).records.map(({ body }) => body as { type?: string; subject?: string; data?: Record<string, unknown> }).filter(({ type }) => type === wanted);

test('a trial that waits for a silent tenant goes on once minTenants is lowered, and its report and the ledger say so', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const [loud, silent] = ['demo-shop', 'demo-bank'].map((id) => ({ ...tenant, id: id as TenantId })) as [Tenant, Tenant];
  const over = { tenants: async () => [loud, silent] };
  const node = await withNext(store, { clock, signer, over });
  const entry = await checked(node);
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  const shown = async (on: Node, from: number): Promise<void> => {
    for (let i = from; i < from + 60; i += 1) {
      await turn(on, `s-${i}`, clock.now(), loud);
      await settle([on]);
    }
  };
  await shown(node, 0);
  assert.match((await node.life.wanting(entry.id, 'canary')).join(), /10 shadow calls were counted, and 20 are needed/);

  const config = configOf();
  const lowered = nodeOn(store, { clock, signer, over, config: { ...config, rollout: { ...config.rollout, minTenants: 1 } } });
  await shown(lowered, 100);
  await lowered.life.advance(entry.id, 'canary', offline(entry), step);
  const ref = (await entryOf(lowered, entry.id))?.reports.find(({ kind }) => kind === 'shadow');
  const signed = await lowered.life.report(ref?.id ?? '');
  assert.equal(signed?.valid, true);
  assert.deepEqual([signed?.report.settings?.minTenants, signed?.report.lowered], [3, { minTenants: 1 }]);
  assert.deepEqual((await toldOf(lowered, 'models.advanced')).at(-1)?.data?.['lowered'], { minTenants: 1 });
  // A higher number does not hold up what is under way.
  const raised = nodeOn(store, { clock, signer, over, config: { ...config, rollout: { ...config.rollout, minTenants: 50 } } });
  assert.doesNotMatch((await raised.life.wanting(entry.id, 'promoted')).join(), /no tenant for more than [01] /);
});

test('a trial that has stood in one stage for a week is told of once a day, whether or not it reaches anybody', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const entry = await inCanary(await withNext(store, { clock, signer }), clock);
  // Its packs are others by now, so that no call is a sample.
  const node = nodeOn(store, { clock, signer, over: { packsOf: () => [] } });
  const told = () => node.events.filter((event) => event === 'standing next').length;
  clock.advance(6 * DAY);
  await ask(node, 'a', clock.now());
  assert.equal(told(), 0);
  clock.advance(DAY);
  for (const key of ['b', 'c', 'd']) await ask(node, key, clock.now());
  assert.equal(told(), 1);
  clock.advance(DAY);
  await ask(node, 'e', clock.now());
  assert.equal(told(), 2);
  await node.life.takeBack(entry.id, step);
  clock.advance(DAY);
  await ask(node, 'f', clock.now());
  assert.equal(told(), 2);
});

/** A canary that was taken back by a process which died before it wrote anything about it. */
async function diedAfter(store: StoreAdapter, shape: Parameters<typeof nodeOn>[1]): Promise<Node> {
  const { ledger } = nodeOn(store, shape).trust;
  const never = () => Promise.reject(new Error('the process is gone'));
  return nodeOn(store, { ...shape, fetcher: failsFar, signer: { ...shape.signer, publicKeys: () => shape.signer.publicKeys(), sign: never }, over: { ledger: { read: ledger.read.bind(ledger), appendPlatform: never } } });
}

test('a rollback whose process died before the ledger had it is written down at the next start, once', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const entry = await inCanary(await withNext(store, { clock, signer }), clock);
  const dying = await diedAfter(store, { clock, signer });
  for (let i = 0; i < 300 && (await entryOf(dying, entry.id))?.stage === 'canary'; i += 1) {
    await ask(dying, `s-${i}`, clock.now());
    await settle([dying]);
  }
  const node = nodeOn(store, { clock, signer });
  assert.equal((await entryOf(node, entry.id))?.stage, 'rolled_back');
  assert.equal((await toldOf(node, 'models.rolled_back')).length, 0);
  await node.life.open();
  await nodeOn(store, { clock, signer }).life.open();
  const [told, ...more] = await toldOf(node, 'models.rolled_back');
  assert.equal(more.length, 0);
  assert.equal(told?.subject, `model:${entry.id}`);
  assert.match(String(told?.data?.['problems']), /^failed: /);
  const signed = await node.life.report(String(told?.data?.['report']));
  assert.deepEqual([signed?.valid, signed?.report.kind, signed?.report.passed], [true, 'canary', false]);
});

test('a start goes on when what is missing in the ledger still cannot be written', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const entry = await inCanary(await withNext(store, { clock, signer }), clock);
  const dying = await diedAfter(store, { clock, signer });
  for (let i = 0; i < 300 && (await entryOf(dying, entry.id))?.stage === 'canary'; i += 1) {
    await ask(dying, `s-${i}`, clock.now());
    await settle([dying]);
  }
  const again = await diedAfter(store, { clock, signer });
  await again.life.open();
  assert.ok(again.events.some((event) => event.startsWith('failed')));
  assert.equal(await ask(again, 'after', clock.now()), 'now');
});

test('a report that never verifies, as after a restart with a temporary key, is told of once', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  await inCanary(await withNext(store, { clock, signer: signerOf() }), clock);
  const node = nodeOn(store, { clock, signer: signerOf('another-key') });
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await ask(node, `s-${i}`, clock.now()), 'now');
    clock.advance(60_000);
  }
  await node.life.list();
  assert.equal(node.events.filter((event) => event === 'resting next').length, 1, node.events.join());
});
