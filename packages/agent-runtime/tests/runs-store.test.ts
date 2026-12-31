/** Where runs are kept: one owner, never forgotten, and found by a request about the person. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantScope, type ErasurePort } from '@ameen/kernel';
import { withRuns, workflowsTarget } from '../src/runs/personal.js';
import { PERSON_OPEN_RUNS, PERSON_RUNS, RUNS, RunLost, RunStore, type Held } from '../src/runs/store.js';
import type { RunRecord } from '../src/runs/types.js';
import { RunFault, holds, worthKeeping } from '../src/runs/values.js';
import { START, memoryStorage } from './harness.js';

const SHOP = tenantScope('demo-shop');
const HOTEL = tenantScope('demo-hotel');
const at = (ms: number): string => new Date(ms).toISOString();

function bench(erasures?: ErasurePort) {
  const time = { now: START };
  const storage = memoryStorage(() => time.now);
  const node = (holder: string): RunStore => new RunStore({ ...storage, crypto: cryptoRegistry, now: () => time.now, holder, leaseMs: 60_000, ...(erasures ? { erasures } : {}) });
  return { time, storage, node, runs: node('node-a') };
}

const record = (id: string, changes: Partial<RunRecord> = {}): RunRecord => ({
  id, flow: { id: 'refund', pack: 'shop', packVersion: '1.0.0', title: { en: 'Refund' }, start: 'ask', digest: 'sha-256:x', steps: [{ id: 'ask', kind: 'ask', next: 'done' }, { id: 'done', kind: 'end' }] },
  customerId: 'cust-7', level: 'authenticated', locale: 'en', persons: ['cust-7'], startedAt: at(START), at: 'ask', taken: 0, history: [], waitsFor: 'nobody', endedAt: '', values: {}, decisions: [], events: [], said: [], receipts: [], ...changes,
});
const WAITING: Partial<RunRecord> = { waitsFor: 'customer', wait: { for: 'customer', what: 'value', slot: 'order', until: START + 7_000_000 }, values: { ask: { order: 'Secretorder' } } };
const ENDED: Partial<RunRecord> = { waitsFor: 'ended', endedAt: at(START), outcome: { end: 'completed' } };

test('of two nodes that take a run one gets it, and whoever lost it cannot write to it', async () => {
  const { runs, node, time } = bench();
  await runs.create(SHOP, record('run-1'), undefined);
  const seen = await runs.read(SHOP, 'run-1') as Held;
  assert.equal(await node('node-b').take(SHOP, seen), undefined, 'its owner still holds it');
  time.now += 60_001;
  const [one, two] = await Promise.all([node('node-b').take(SHOP, seen), node('node-c').take(SHOP, seen)]);
  assert.equal([one, two].filter(Boolean).length, 1);
  const winner = (one ?? two) as Held;
  await assert.rejects(runs.save(SHOP, seen, seen.record), RunLost);
  const saved = await runs.save(SHOP, winner, { ...winner.record, taken: 1 });
  assert.equal((await runs.read(SHOP, 'run-1'))?.record.taken, 1);
  await assert.rejects(runs.leave(SHOP, winner, winner.record), RunLost, 'an owner that was overtaken by itself has an old version');
  await runs.leave(SHOP, saved, { ...saved.record, ...WAITING });
  assert.equal((await runs.read(SHOP, 'run-1'))?.record.lease, undefined);
});

test('before a run is held or left waiting, the job that looks at it again is queued', async () => {
  const { runs, storage, time } = bench();
  const looks = (): number[] => storage.looks.map((look) => look.at - START);
  const created = await runs.create(SHOP, record('run-1'), undefined);
  assert.deepEqual(looks(), [60_000]);
  const left = await runs.leave(SHOP, created, { ...created.record, ...WAITING });
  assert.deepEqual(looks(), [60_000, 7_000_000]);
  time.now += 1000;
  const taken = await runs.take(SHOP, left) as Held;
  assert.deepEqual(looks().at(-1), 61_000);
  await runs.leave(SHOP, taken, taken.record, time.now + 5000);
  assert.deepEqual(looks().at(-1), 6000, 'sooner than its own time, when that was asked');
  // The queue does not answer: then the state is not written either, so that no run waits for a job that is not there.
  const before = await runs.read(SHOP, 'run-1') as Held;
  storage.failAt = storage.writes + 1;
  await assert.rejects(runs.take(SHOP, before));
  storage.failAt = undefined;
  assert.deepEqual(await runs.read(SHOP, 'run-1'), before);
  // One that ended needs none.
  const again = await runs.take(SHOP, before) as Held;
  const count = looks().length;
  await runs.leave(SHOP, again, { ...again.record, ...ENDED });
  assert.equal(looks().length, count);
});

test('a run is given out and erased with its person, whatever it waits for, and nobody else’s is', async () => {
  const { runs, storage } = bench();
  const none = { name: 'conversations', collect: async () => [], erase: async () => 0 };
  const source = withRuns(none, runs);
  const mine = await runs.create(SHOP, record('run-1', { ...WAITING, decisions: [{ step: 'ok', taken: 1, covers: 'do', digest: 'd', accepted: true, by: 'staff-sara', persons: ['staff-sara'], record: 4, at: at(START) }] }), undefined);
  await runs.create(SHOP, record('run-2', { customerId: 'cust-8' }), undefined);
  await runs.create(HOTEL, record('run-3'), undefined);
  const [found, ...others] = await source.collect(SHOP, 'cust-7') as any[];
  assert.equal(others.length, 0);
  assert.deepEqual([found.kind, found.workflow, found.values.ask.order, found.decisions[0].accepted], ['workflow', 'refund', 'Secretorder', true]);
  assert.equal(JSON.stringify(found).includes('staff-sara'), false);
  assert.equal(await source.erase?.(SHOP, 'cust-7'), 1);
  assert.deepEqual(await source.collect(SHOP, 'cust-7'), []);
  // Whoever was stepping it finds that at the next write.
  await assert.rejects(runs.save(SHOP, mine, mine.record), RunLost);
  assert.equal(storage.dump().includes('Secretorder'), false);
  for (const namespace of [PERSON_RUNS, PERSON_OPEN_RUNS]) assert.equal((await storage.kv.list(SHOP, namespace)).items.length, 1, namespace);
  assert.equal((await runs.openOf(SHOP, 'cust-8')).length + (await runs.openOf(HOTEL, 'cust-7')).length, 2);
});

test('a run that begins while its person is erased is taken back', async () => {
  let erased = false;
  const conflict = (): never => { throw new PlatformError(ErrorCodes.CONFLICT); };
  const { runs, storage } = bench({ stamp: async () => 'one', holds: async () => (erased ? conflict() : undefined) });
  erased = true;
  await assert.rejects(runs.create(SHOP, record('run-1', WAITING), 'one'), { code: 'conflict' });
  assert.equal(await runs.read(SHOP, 'run-1'), undefined);
  for (const namespace of [PERSON_RUNS, PERSON_OPEN_RUNS]) assert.equal((await storage.kv.list(SHOP, namespace)).items.length, 0, namespace);
});

test('what a customer is asked or still has to be told is found, and what is over and told is not', async () => {
  const { runs } = bench();
  const [a, b, c] = [await runs.create(SHOP, record('run-1'), undefined), await runs.create(SHOP, record('run-2', { startedAt: at(START + 1) }), undefined), await runs.create(SHOP, record('run-3', { startedAt: at(START + 2) }), undefined)];
  await runs.leave(SHOP, a, { ...a.record, ...WAITING });
  const told = await runs.leave(SHOP, b, { ...b.record, ...ENDED, said: ['It was done.'] });
  await runs.leave(SHOP, c, { ...c.record, ...ENDED });
  const open = async (): Promise<string[]> => (await runs.openOf(SHOP, 'cust-7')).map(({ record: { id } }) => id);
  assert.deepEqual(await open(), ['run-1', 'run-2']);
  await runs.note(SHOP, told, { ...told.record, said: [] });
  assert.deepEqual(await open(), ['run-1']);
  assert.equal((await runs.allOf(SHOP, 'cust-7')).length, 3, 'a request about the person still finds all of them');
});

test('retention removes what ended long enough ago, and nothing that goes on', async () => {
  const { runs, storage } = bench();
  const target = workflowsTarget(runs);
  for (const [id, days] of [['run-1', 0], ['run-2', 5]] as const) {
    const held = await runs.create(SHOP, record(id), undefined);
    await runs.leave(SHOP, held, { ...held.record, ...ENDED, endedAt: at(START + days * 86_400_000) });
  }
  const open = await runs.create(SHOP, record('run-3', { startedAt: at(START - 80 * 86_400_000) }), undefined);
  await runs.leave(SHOP, open, { ...open.record, ...WAITING });
  assert.equal(await target.purge(SHOP, at(START + 86_400_000)), 1);
  assert.deepEqual((await runs.allOf(SHOP, 'cust-7')).map(({ id }) => id).sort(), ['run-2', 'run-3']);
  assert.equal(await target.purge(SHOP, at(START + 86_400_000)), 0);
  assert.equal((await storage.kv.list(SHOP, PERSON_RUNS)).items.length, 2);
  await assert.rejects(target.purge(SHOP, 'yesterday'), { code: 'validation_failed' });
});

test('retention leaves a run that somebody wrote to meanwhile findable for a request about its person', async () => {
  const { runs, storage, node, time } = bench();
  const held = await runs.create(SHOP, record('run-1'), undefined);
  const ended = await runs.leave(SHOP, held, { ...held.record, ...ENDED, said: ['It was done.'] });
  const busy = new RunStore({ ...storage, crypto: cryptoRegistry, now: () => time.now, holder: 'node-b', leaseMs: 60_000, documents: { ...storage.documents, query: async (...given: Parameters<typeof storage.documents.query>) => {
    const page = await storage.documents.query(...given);
    if ((await runs.read(SHOP, 'run-1'))?.version === ended.version) await node('node-c').note(SHOP, ended, { ...ended.record, said: [] });
    return page;
  } } as typeof storage.documents });
  assert.equal(await busy.purge(SHOP, at(START + 1)), 0);
  assert.deepEqual((await runs.allOf(SHOP, 'cust-7')).map(({ id }) => id), ['run-1']);
  assert.equal(await runs.erase(SHOP, 'cust-7'), 1);
});

test('a run that grows beyond its bound is not written', async () => {
  const { runs, storage } = bench();
  const held = await runs.create(SHOP, record('run-1'), undefined);
  await assert.rejects(runs.save(SHOP, held, { ...held.record, values: { ask: { text: 'x'.repeat(100_000) } } }), (error: unknown) => error instanceof RunFault && error.reason === 'too_large');
  assert.equal((await storage.documents.get(SHOP, RUNS, 'run-1'))?.version, 1);
});

test('a comparison that cannot be made is never "no"', () => {
  const values = { ask: { amount: 120, city: 'North' }, do: { total: '****', name: '****4321', mail: '[redacted]', key: 'sha-256:abc' } };
  const one = (op: string, value: unknown, from = '/ask/amount') => holds({ from, op, value, next: 'x' } as never, values, record('run-1').flow);
  assert.deepEqual([one('gt', 100), one('gt', 120), one('gte', 120), one('lt', 121), one('lte', 119), one('eq', 120), one('in', [1, 120]), one('in', [1]), one('eq', 'North', '/ask/city')], [true, false, true, true, false, true, true, false, true]);
  for (const [op, value, from] of [['gt', 100, '/do/total'], ['gt', 100, '/do/none'], ['gt', 100, '/none/total'], ['eq', '120', '/ask/amount'], ['in', ['120'], '/ask/amount'], ['lt', 5, '/ask/city'], ['eq', 1, '/ask'], ['eq', 'x', '/do/name'], ['in', ['x'], '/do/mail'], ['eq', 'x', '/do/key']] as const) {
    assert.throws(() => one(op, value, from), (error: unknown) => error instanceof RunFault && error.reason === 'not_comparable', `${from} ${op}`);
  }
});

test('of a result a run keeps what a later step reads, and no more', () => {
  const flow = record('x', {}).flow;
  const reading = { ...flow, steps: [...flow.steps, { id: 'tell', kind: 'notify' as const, action: 'a.b', arguments: { state: { from: '/do/state' }, first: { from: '/do/items/0/id' }, gone: { from: '/do/none' } } }] };
  assert.deepEqual(worthKeeping(reading, 'do', { state: 'done', card: '4000', items: [{ id: 'i-1', name: 'Pat' }, { id: 'i-2' }] }), { values: { state: 'done', items: { 0: { id: 'i-1' } } }, whole: true });
  assert.deepEqual(worthKeeping(reading, 'do', { state: 'x'.repeat(5000), items: [{ id: 'i-1' }] }), { values: { items: { 0: { id: 'i-1' } } }, whole: false }, 'what is too large is left out, and that is said');
});
