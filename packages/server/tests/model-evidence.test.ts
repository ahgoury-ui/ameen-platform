/** What the inventory and the reports show to an auditor: each state of a signature, and which models concern a tenant. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelEntry } from '@ameen/evals';
import { ErrorCodes, PlatformError, createManualClock, platformScope, type Tenant } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import type { LedgerSigner } from '@ameen/trust';
import { reservedScope } from '../src/platform-log.js';
import { PACK, START, checked, inCanary, nodeOn, offline, signerOf, step, tenant, withNext, type Node, type Shape } from './lifecycle-kit.js';

const REPORTS = 'models.reports';
const OTHER = { id: 'bank', version: '1.0.0', digest: 'sha-256:bank' };
/** A tenant with a pack nobody examined the model with. */
const elsewhere: Tenant = { ...tenant, id: 'demo-bank' as Tenant['id'], packIds: ['bank'] };
const packsOf = ({ packIds }: Tenant) => (packIds.includes('bank') ? [OTHER] : [PACK]);

function world() {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const shape: Shape = { clock, signer: signerOf(), over: { packsOf } };
  return { clock, store, shape };
}
const entryOf = async ({ life }: Node, id: string): Promise<ModelEntry> => (await life.list()).find((one) => one.id === id) as ModelEntry;
const routesFor = async ({ life }: Node, who: Tenant) => (await life.evidence.concerning(who)).map(({ entry: { route, stage }, answers }) => [route, stage, answers]);

test('a signature is valid, not valid, or cannot be checked, and only a valid report is shown', async () => {
  const { store, shape } = world();
  const node = await withNext(store, shape);
  const entry = await checked(node);
  const look = async (one: Node) => (await one.life.evidence.of(await entryOf(one, entry.id))).evidence.map(({ signed, report, sameEngine }) => [signed, report?.packs?.length, sameEngine]);
  assert.deepEqual(await look(node), [['valid', 1, true]]);
  assert.deepEqual(await look(nodeOn(store, { ...shape, over: { packsOf, engine: 'sha-256:another' } })), [['valid', 1, false]]);

  const away: LedgerSigner = { ...shape.signer, sign: (bytes) => shape.signer.sign(bytes), publicKeys: async () => { throw new PlatformError(ErrorCodes.UNAVAILABLE, 'away'); } };
  const blind = nodeOn(store, { ...shape, signer: away });
  assert.deepEqual(await look(blind), [['unchecked', undefined, undefined]]);
  const { signed, valid } = (await blind.life.report(offline(entry))) ?? {};
  assert.deepEqual([signed, valid], ['unchecked', false], 'and whoever reads the report itself is told the same, with no failure');
  assert.deepEqual(await look(nodeOn(store, { ...shape, signer: signerOf() })), [['not_valid', undefined, undefined]], 'signed by another key');

  const scope = reservedScope(platformScope());
  const kept = await store.storage.documents.get(scope, REPORTS, offline(entry));
  const { report, signature } = structuredClone(kept?.value) as any;
  const put = async (value: unknown) => store.storage.documents.put(scope, REPORTS, offline(entry), value as never);
  await put({ report: { ...report, passed: false }, signature });
  assert.deepEqual(await look(node), [['not_valid', undefined, undefined]]);
  await put({ report: null, signature: 'none' });
  assert.deepEqual(await look(node), [['not_valid', undefined, undefined]]);
  await store.storage.documents.delete(scope, REPORTS, offline(entry));
  assert.deepEqual(await look(node), [['not_valid', undefined, undefined]]);
});

test('a valid report about another model says nothing about this one', async () => {
  const { store, shape } = world();
  const node = await withNext(store, shape);
  const first = await checked(node);
  await node.life.takeBack(first.id, step);
  const second = await node.life.register('next', 'now', step);
  const { evidence } = await node.life.evidence.of({ ...second, reports: first.reports });
  assert.deepEqual(evidence.map(({ signed, report }) => [signed, report]), [['not_valid', undefined]]);
});

test('a tenant is shown the models its customers meet or met: not one that is only named, nor a trial that never reached it', async () => {
  const { clock, store, shape } = world();
  const node = await withNext(store, shape);
  const named = await checked(node);
  for (const who of [tenant, elsewhere]) assert.deepEqual(await routesFor(node, who), [['now', 'adopted', true]]);
  await node.life.takeBack(named.id, step);
  assert.deepEqual(await routesFor(node, tenant), [['now', 'adopted', true]], 'given up before it met anybody');

  const { id } = await inCanary(node, clock);
  assert.deepEqual(await routesFor(node, tenant), [['now', 'adopted', true], ['next', 'canary', true]]);
  assert.deepEqual(await routesFor(node, elsewhere), [['now', 'adopted', true]]);
  await node.life.takeBack(id, step);
  assert.deepEqual(await routesFor(node, tenant), [['now', 'adopted', true], ['next', 'rolled_back', false]], 'what was tried on its customers stays');
  assert.deepEqual(await routesFor(node, elsewhere), [['now', 'adopted', true]]);

  const [{ id: report } = { id: '' }] = (await entryOf(node, id)).reports;
  await store.storage.documents.delete(reservedScope(platformScope()), REPORTS, report);
  assert.equal((await routesFor(node, elsewhere)).length, 2, 'where nobody can tell any more, it is said');
});

test('a model that was taken over and is gone did serve, and stays in sight', async () => {
  const { store, shape } = world();
  const node = nodeOn(store, shape);
  await node.life.open();
  const next = (await node.life.list()).find(({ route }) => route === 'next') as ModelEntry;
  await node.life.takeBack(next.id, step);
  assert.deepEqual(await routesFor(node, tenant), [['now', 'adopted', true], ['next', 'withdrawn', false]]);
});
