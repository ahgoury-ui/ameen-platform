/** The list of turns: newest first, a page at a time, over long gaps of time and through crowded moments. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createIdGenerator, tenantScope, type Holdings, type StoredEvent, type TenantScope } from '@ameen/kernel';
import { listTurns } from '../src/turn-list.js';

const DAY = 86_400_000;
const START = Date.parse('2026-01-10T00:00:00.000Z');
const SHOP = tenantScope('demo-shop');

function log(times: readonly number[]) {
  const streams = new Map<string, StoredEvent>();
  const ids = times.map((at, n) => {
    const id = createIdGenerator({ clock: { now: () => at } as never, randomBytes: (length) => new Uint8Array(length).map((_, index) => (index < 8 ? 0 : index === 8 ? n >> 8 : n & 255)) }).next('turn');
    const type = n === 1 ? 'turn.received' : n === 2 ? 'turn.abandoned' : 'turn.completed';
    streams.set(`runtime.turn.${id}`, { stream: '', sequence: 3, recordedAt: '', type, data: { sessionId: `s-${n % 2}`, trace: { turnId: id } } } as unknown as StoredEvent);
    return id;
  });
  let calls = 0;
  const holdings: Holdings = {
    async list(_scope: TenantScope, _kind, { prefix = '', limit = 100 } = {}) {
      calls += 1;
      const all = [...streams.keys(), 'trust.ledger'].filter((name) => name.startsWith(prefix)).sort();
      return { items: all.slice(0, limit), ...(all.length > limit ? { cursor: 'more' } : {}) };
    },
  };
  const events = { bounds: async () => ({ last: 3, firstRetained: 3 }), read: async (_scope: TenantScope, stream: string) => [streams.get(stream)!] };
  return { ids, deps: { events, holdings, now: () => START + 400 * DAY }, calls: () => calls };
}

test('turns come newest first over gaps of months, and pages join without a gap or a repeat', async () => {
  const { ids, deps } = log([START, START + 1, START + 2, START + 90 * DAY, START + 91 * DAY, START + 400 * DAY]);
  const all = await listTurns(deps, SHOP);
  assert.deepEqual(all.items.map(({ turnId }) => turnId), [...ids].reverse());
  assert.equal(all.cursor, undefined);
  assert.deepEqual(all.items.map(({ state }) => state), ['ended', 'ended', 'ended', 'abandoned', 'running', 'ended']);
  const seen: string[] = [];
  let before: string | undefined;
  do {
    const page = await listTurns(deps, SHOP, { limit: 2, ...(before ? { before } : {}) });
    seen.push(...page.items.map(({ turnId }) => turnId));
    before = page.cursor;
  } while (before);
  assert.deepEqual(seen, [...ids].reverse());
  assert.deepEqual((await listTurns(deps, SHOP, { sessions: ['s-1', 'ses_x'] })).items.map(({ sessionId }) => sessionId), ['s-1', 's-1']);
});

test('a moment with more turns than one look returns is taken apart, and the newest still come first', async () => {
  const { ids, deps, calls } = log(Array.from({ length: 1300 }, (_, n) => START + Math.floor(n / 700)));
  const page = await listTurns(deps, SHOP, { limit: 100 });
  assert.deepEqual(page.items.map(({ turnId }) => turnId), [...ids].sort().reverse().slice(0, 100));
  assert.ok(calls() < 700, String(calls()));
});

test('an unusable page is refused, and a tenant without turns has none', async () => {
  const { deps } = log([]);
  assert.deepEqual(await listTurns(deps, SHOP), { items: [] });
  for (const options of [{ limit: 0 }, { limit: 101 }, { before: 'x' }, { before: 'turn_../x' }]) {
    await assert.rejects(listTurns(deps, SHOP, options), (error) => error instanceof PlatformError && error.code === ErrorCodes.VALIDATION_FAILED);
  }
});
