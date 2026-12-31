/** The figures of the cost and quality views: every record counted once whatever dies or runs beside it, reading that stays bounded, and each tenant alone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import { USAGE_STREAM, type Budgets, type StoredUsage } from '@ameen/model-gateway';
import { MemoryStore } from '@ameen/store';
import { FIGURES } from '../src/figures/fold.js';
import { createFigures, type Figures, type FiguresDeps } from '../src/figures/index.js';
import { measureOf } from '../src/figures/quality.js';

const SHOP = tenantScope('demo-shop');
const BANK = tenantScope('demo-bank');
const NOON = Date.parse('2026-12-20T12:00:00Z');
const DAY = 86_400_000;

const call = (changes: Record<string, unknown> = {}): JsonObject => ({
  task: 'compose', route: 'now', provider: 'openai_compatible', model: 'now-model', outcome: 'served', inputTokens: 80, outputTokens: 20, estimated: false, cost: '0.0003', currency: 'USD',
  latencyMs: 5, cached: false, fallbackDepth: 0, fallback: [], trace: { channel: 'web' }, at: new Date(NOON).toISOString(), ...changes,
}) as JsonObject;

interface Entry { readonly type: string; readonly data?: JsonObject; readonly at?: number }
interface Kit {
  readonly storage: StoragePort;
  /** How many records were read, of either kind. */
  readonly read: { count: number };
  readonly time: { now: number };
  used(scope: TenantScope, ...calls: JsonObject[]): Promise<void>;
  wrote(scope: TenantScope, ...entries: Entry[]): void;
  figures(storage?: StoragePort): Figures;
}

function kit(budgets: Budgets | 'unlimited' = 'unlimited'): Kit {
  const { storage } = new MemoryStore({});
  const read = { count: 0 };
  const time = { now: NOON };
  const ledgers = new Map<string, { sequence: number; recordedAt: string; kind: string; body: JsonObject }[]>();
  const spent = { day: { key: '2026-12-20', tokens: 300, cost: '0.5' }, month: { key: '2026-12', tokens: 900, cost: '1.5' } };
  const deps = (own: StoragePort): FiguresDeps => ({
    storage: own, clock: { now: () => time.now },
    models: {
      settings: { get: async () => ({ settings: { allowedRoutes: '*', budgets }, version: 0 }) }, spent: async () => spent,
      usage: { read: async (scope: TenantScope, { afterSequence = 0, limit = 100 } = {}) => {
        const found = await storage.events.read(scope, USAGE_STREAM, { afterSequence, limit });
        read.count += found.length;
        return found.map(({ data, sequence }) => ({ ...(data as unknown as StoredUsage), sequence }));
      } },
    } as unknown as FiguresDeps['models'],
    trust: { ledger: { read: async (scope: TenantScope, { afterSequence = 0, limit = 100 } = {}) => {
      const all = ledgers.get(scope.tenantId) ?? [];
      const records = all.filter(({ sequence }) => sequence > afterSequence).slice(0, limit);
      read.count += records.length;
      return { records, bounds: { last: all.length, firstRetained: 1 } };
    } } } as unknown as FiguresDeps['trust'],
  });
  return {
    storage, read, time,
    used: async (scope, ...calls) => void (await storage.events.append(scope, USAGE_STREAM, calls.map((data) => ({ type: 'model.call', data })))),
    wrote(scope, ...entries) {
      const all = ledgers.get(scope.tenantId) ?? [];
      for (const { type, data = {}, at = NOON } of entries) all.push({ sequence: all.length + 1, recordedAt: new Date(at).toISOString(), kind: 'entry', body: { type, data } });
      ledgers.set(scope.tenantId, all);
    },
    figures: (own = storage) => createFigures(deps(own)),
  };
}

test('costs by day, by model and by channel, exact to the last digit, held against the budget', async () => {
  const k = kit({ timeZone: 'Asia/Dubai', daily: { tokens: 1000, cost: '0.001' }, monthly: { cost: '3' } });
  // 21:00 in London is the next day in Dubai, where this budget begins its day.
  await k.used(SHOP, call({ at: '2026-12-18T21:00:00.000Z' }), call(), call({ trace: { channel: 'voice' }, cost: '0.0000000001' }), call({ trace: {}, fallbackDepth: 1, estimated: true }), call({ model: 'free', cost: undefined, currency: undefined, outcome: 'failed', outputTokens: 0 }));
  const costs = await k.figures().costs(SHOP, 7);
  assert.deepEqual(costs.days.map(({ day, calls, tokens, cost }) => [day, calls, tokens, cost]), [['2026-12-20', 4, 380, '0.0006000001 USD'], ['2026-12-19', 1, 100, '0.0003 USD']]);
  assert.deepEqual([costs.days[0]?.ofBusiest, costs.days[1]?.ofBusiest], [1, 100 / 380]);
  assert.ok(Math.abs((costs.days[0]?.ofBudget ?? 0) - 0.6000001) < 1e-9, 'the share of the budget that is used up first');
  assert.deepEqual(costs.models.map(({ model, channel, calls, tokens, currency, fallback, failed, estimatedTokens }) => [model, channel, calls, tokens, currency, fallback, failed, estimatedTokens]), [
    ['now-model', 'web', 2, 200, 'USD', 0, 0, 0], ['now-model', 'voice', 1, 100, 'USD', 0, 0, 0], ['now-model', 'not_known', 1, 100, 'USD', 1, 0, 100], ['free', 'web', 1, 80, '', 0, 1, 0],
  ]);
  assert.deepEqual([costs.total.calls, costs.total.cost, costs.total.unpricedTokens, costs.total.estimatedTokens, costs.complete, costs.timeZone], [5, '0.0009000001 USD', 80, 100, true, 'Asia/Dubai']);
  assert.deepEqual(costs.budget, [
    { id: 'day', period: '2026-12-20', tokens: 300, tokenLimit: 1000, ofTokens: 0.3, cost: '0.5', costLimit: '0.001', ofCost: 500 }, { id: 'month', period: '2026-12', tokens: 900, cost: '1.5', costLimit: '3', ofCost: 0.5 },
  ]);
  assert.equal((await k.figures().costs(SHOP, 1)).days.length, 1, 'only the days asked for');
});

test('how messages ended, what the check of answers held back, and which attacks were blocked', async () => {
  const k = kit();
  const ended = (status: string): Entry => ({ type: 'runtime.turn.completed', data: { status } });
  k.wrote(SHOP, ...['answered', 'answered', 'answered', 'handed_off', 'needs_input', 'needs_confirmation', 'needs_step_up', 'refused', 'constructor'].map(ended),
    { type: 'runtime.turn.failed', data: { reason: 'internal' } }, { type: 'runtime.turn.failed', data: { reason: 'stopped' } }, { type: 'runtime.turn.refused' }, { type: 'runtime.answer.rejected', data: { reason: 'number' } },
    { type: 'runtime.guard.input', data: { category: 'prompt_injection' } }, { type: 'runtime.guard.input', data: { category: 'card_number', removed: 1 } }, { type: 'policy.decided' }, { type: 'runtime.turn.completed', data: { status: 'answered' }, at: NOON - DAY });
  const { total, days } = await k.figures().quality(SHOP, 7);
  assert.deepEqual(days.map(({ day, turns }) => [day, turns]), [['2026-12-20', 11], ['2026-12-19', 1]]);
  assert.deepEqual(total, { answered: 4, handedOff: 1, asked: 3, refused: 3, failed: 1, heldBack: 1, blocked: 1, turns: 12, answeredShare: 4 / 9, handedOffShare: 1 / 9 });
  assert.equal(measureOf('toString', {}), undefined);
  assert.equal(measureOf('runtime.turn.completed', { status: 'with_person' }), undefined, 'a message to a person is no answer of the assistant, and none that is missing');
  assert.deepEqual(['stopped', 'busy', 'runs_elsewhere'].map((reason) => measureOf('runtime.turn.refused', { reason })), ['refused', 'failed', undefined]);
});

test('a process that dies in the middle and several that count at once count every record once', async () => {
  const k = kit();
  for (let day = 0; day < 6; day += 1) await k.used(SHOP, ...Array.from({ length: 150 }, () => call({ at: new Date(NOON - day * DAY).toISOString() })));
  // It dies after it kept some of the days, or all of them, and before it said so.
  for (const survives of [0, 2, 5]) {
    let writes = 0;
    const fails = async (): Promise<never> => Promise.reject(new Error('the process is gone'));
    const documents = { ...k.storage.documents, get: k.storage.documents.get.bind(k.storage.documents), query: k.storage.documents.query.bind(k.storage.documents), put: ((...args: Parameters<StoragePort['documents']['put']>) => ((writes += 1) > survives ? fails() : k.storage.documents.put(...args))) as StoragePort['documents']['put'] };
    const kv = { ...k.storage.kv, get: k.storage.kv.get.bind(k.storage.kv), set: fails };
    await assert.rejects(k.figures({ ...k.storage, events: k.storage.events, documents, kv } as StoragePort).costs(SHOP, 30));
  }
  const several = [k.figures(), k.figures(), k.figures()];
  await Promise.all([...several.map((one) => one.tend(SHOP)), ...several.map((one) => one.costs(SHOP, 30)), k.used(SHOP, ...Array.from({ length: 70 }, () => call()))]);
  const { total, days } = await k.figures().costs(SHOP, 30);
  assert.deepEqual([total.calls, total.tokens, total.cost], [970, 97_000, '0.291 USD']);
  assert.deepEqual(days.map(({ calls }) => calls), [220, 150, 150, 150, 150, 150]);
});

test('of a ledger that is shorter than what was counted of it, nobody says that everything is counted', async () => {
  const k = kit();
  k.wrote(SHOP, { type: 'runtime.turn.completed', data: { status: 'answered' } });
  assert.equal((await k.figures().quality(SHOP, 30)).complete, true);
  const { version = 0 } = (await k.storage.kv.get(SHOP, FIGURES, 'quality')) ?? {};
  await k.storage.kv.set(SHOP, FIGURES, 'quality', { after: 9 }, { ifVersion: version });
  assert.equal((await k.figures().quality(SHOP, 30)).complete, false);
});

test('looking reads a bounded part of the records and says when there are more; a round of the server counts the rest, and then nothing is read again', async () => {
  const k = kit();
  for (let part = 0; part < 6; part += 1) await k.used(SHOP, ...Array.from({ length: 500 }, () => call()));
  const first = await k.figures().costs(SHOP, 30);
  assert.deepEqual([first.complete, first.total.calls, k.read.count], [false, 2000, 2000]);
  await k.figures().tend(SHOP);
  k.read.count = 0;
  const after = await k.figures().costs(SHOP, 30);
  assert.deepEqual([after.complete, after.total.calls, k.read.count], [true, 3000, 0]);
});

test('a day with very many models stays one small document, and nothing of it is lost', async () => {
  const k = kit();
  await k.used(SHOP, ...Array.from({ length: 400 }, (_none, index) => call({ model: `model-${index}` })));
  const { total, models } = await k.figures().costs(SHOP, 1);
  assert.deepEqual([total.calls, models[0]?.model, models[0]?.calls], [400, 'other', 200]);
  const [stored] = (await k.storage.documents.query(SHOP, FIGURES, {})).items;
  assert.ok(JSON.stringify(stored).length < 60_000);
});

test('one tenant is counted without the other, and days that are too old are neither counted nor kept', async () => {
  const k = kit();
  await k.used(SHOP, call(), call({ at: new Date(NOON - 500 * DAY).toISOString() }));
  await k.used(BANK, call({ model: 'bank-model' }));
  const [shop, bank] = [await k.figures().costs(SHOP, 90), await k.figures().costs(BANK, 90)];
  assert.deepEqual([shop.models.map(({ model }) => model), bank.models.map(({ model }) => model)], [['now-model'], ['bank-model']]);
  assert.equal((await k.storage.documents.query(SHOP, FIGURES, {})).items.length, 1);
  k.time.now = NOON + 401 * DAY;
  await k.figures().tend(SHOP);
  assert.equal((await k.storage.documents.query(SHOP, FIGURES, {})).items.length, 0);
  assert.equal((await k.storage.documents.query(BANK, FIGURES, {})).items.length, 1);
});
