/** The requests an effect looks at: each once, what is missing said, and an end to the reading. Decision 0121. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { MOST_RECORDS, MOST_REQUESTS, hasHistory, readHistory, type HistoryDeps } from '../src/effects/history.js';

const SHOP = tenantScope('demo-shop');
const [NOON, MINUTE, DAY] = [Date.parse('2026-12-20T12:00:00Z'), 60_000, 86_400_000];
interface Entry { readonly sequence: number; readonly recordedAt: string; readonly kind: string; readonly body: JsonObject }

const receipt = (sequence: number, at: number, more: JsonObject = {}): Entry => ({
  sequence, kind: 'receipt', recordedAt: new Date(at + 5).toISOString(),
  body: { id: `rcp_${sequence}`, idempotencyKey: `key_${sequence}`, sessionId: 's', actor: { kind: 'customer', id: 'cust-1' }, action: { id: 'orders.x', version: '1', access: 'read', riskTier: 'low' }, policy: { decidedAt: new Date(at).toISOString() }, ...more },
});
const other = (sequence: number, at: number): Entry => ({ sequence, kind: 'entry', recordedAt: new Date(at).toISOString(), body: { type: 'turn' } });

function kit(records: readonly Entry[], firstRetained = 1, facts: ReadonlyMap<string, unknown> = new Map()) {
  const read = { count: 0 };
  const last = records.at(-1)?.sequence ?? 0;
  const deps = {
    trust: {
      ledger: { read: async (_scope: unknown, { afterSequence = 0, limit = 100 } = {}) => {
        // The sequence of a dense ledger is its place, so that a long one is not searched.
        const found = records.length === last ? records.slice(afterSequence, afterSequence + limit) : records.filter(({ sequence }) => sequence > afterSequence).slice(0, limit);
        read.count += found.length;
        return { records: found, bounds: { last, firstRetained } };
      } },
      persons: { known: async (_scope: unknown, id: string) => ({ ids: [], digests: [`named-${id}`, `plain-${id}`].map((value) => ({ alg: 'x', value })) }) },
    },
    facts: { read: async () => facts },
  } as unknown as HistoryDeps;
  const history = (days = 30, before = 0, over = () => false) => readHistory(deps, SHOP, { from: NOON - days * DAY, before, to: NOON, over });
  return { deps, read, history };
}

test('each request is there once: not the answer to a question, not a second receipt of the same decision, not a receipt without one', async () => {
  const at = NOON - DAY;
  const { history } = kit([receipt(1, at), other(2, at), receipt(3, at, { idempotencyKey: 'key_1' }), receipt(4, at + MINUTE, { continues: 'rcp_1' }), { ...receipt(5, at + 2 * MINUTE), body: { id: 'rcp_5', action: {} } }, receipt(6, at + 3 * MINUTE)]);
  const { requests, cut } = await history();
  assert.deepEqual([requests.map(({ id }) => id), cut], [['rcp_1', 'rcp_6'], undefined]);
  assert.deepEqual(requests.map(({ customer, facts }) => [customer, facts]), [['named-cust-1', undefined], ['named-cust-1', undefined]], 'one without facts is there, with the name that its limits count under');
});

test('what lies before the period is there for the limits alone, and the reading ends there', async () => {
  const { history, read } = kit([receipt(1, NOON - 9 * DAY), receipt(2, NOON - 7.5 * DAY), receipt(3, NOON - DAY)]);
  const { requests, from, completeSince, cut } = await history(7, DAY);
  assert.deepEqual([requests.map(({ id }) => id), from, completeSince, cut], [['rcp_2', 'rcp_3'], NOON - 7 * DAY, NOON - 8 * DAY, undefined]);
  assert.ok(read.count <= 4);
});

test('a ledger whose beginning is gone, or with a gap, is not taken for a whole one', async () => {
  const purged = await kit([receipt(5, NOON - DAY), receipt(6, NOON - MINUTE)], 5).history();
  assert.deepEqual([purged.cut, purged.completeSince], ['purged', NOON - DAY + 5]);
  const gap = await kit([receipt(1, NOON - 3 * DAY), receipt(4, NOON - DAY), receipt(5, NOON - MINUTE)]).history();
  assert.equal(gap.completeSince, NOON - DAY + 5, 'what was between them nobody knows');
  assert.equal(gap.cut, 'purged');
});

test('there is an end to the requests, the records and the time, and the answer says which', async () => {
  const many = Array.from({ length: MOST_REQUESTS + 10 }, (_, index) => receipt(index + 1, NOON - DAY + index * 1000));
  const { from, cut } = await kit(many).history();
  assert.deepEqual([from, cut], [NOON - DAY + 10_000, 'requests'], 'the newest are looked at');

  const long = Array.from({ length: MOST_RECORDS + 5000 }, (_, index) => other(index + 1, NOON - DAY + index));
  const world = kit(long);
  assert.equal((await world.history()).cut, 'records');
  assert.ok(world.read.count <= MOST_RECORDS + 1001, String(world.read.count));
  assert.equal(await hasHistory(world.deps.trust, SHOP, { since: 0, over: () => false }), true, 'no end was reached: there may be some');

  let looks = 0;
  const slow = await kit(long).history(30, 0, () => (looks += 1) > 2);
  assert.equal(slow.cut, 'time');
});

test('a person who was named in another way before is one person, and a name nobody can place is no memory', async () => {
  const of = (id?: string) => ({ v: 1, customer: { authLevel: 'authenticated', ...(id === undefined ? {} : { id }) } });
  const facts = new Map(['named-cust-1', 'plain-cust-1', 'gone-cust-1', undefined].map((id, index) => [`rcp_${index + 1}`, of(id)]));
  const { requests } = await kit([1, 2, 3, 4].map((sequence) => receipt(sequence, NOON - DAY + sequence * MINUTE)), 1, facts).history();
  assert.deepEqual(requests.map((one) => one.facts?.customer.id), ['named-cust-1', 'named-cust-1', undefined, undefined]);
  assert.deepEqual(requests.map((one) => [one.facts !== undefined, one.customer]), [[true, undefined], [true, undefined], [false, 'named-cust-1'], [true, undefined]]);
});

test('looking for a history has a bound of its own', async () => {
  const world = kit(Array.from({ length: 20_000 }, (_, index) => other(index + 1, NOON - DAY + index)));
  assert.equal(await hasHistory(world.deps.trust, SHOP, { since: 0, over: () => false, most: 5000 }), true, 'the end was not seen');
  assert.ok(world.read.count <= 5001, String(world.read.count));
});

test('there is no history only where the whole of it was seen', async () => {
  const reach = { since: NOON - 90 * DAY, over: () => false };
  assert.equal(await hasHistory(kit([]).deps.trust, SHOP, reach), false);
  assert.equal(await hasHistory(kit([other(1, NOON)]).deps.trust, SHOP, reach), false);
  assert.equal(await hasHistory(kit([receipt(1, NOON - 91 * DAY)]).deps.trust, SHOP, reach), false);
  assert.equal(await hasHistory(kit([receipt(1, NOON - 89 * DAY), other(2, NOON)]).deps.trust, SHOP, reach), true);
  assert.equal(await hasHistory(kit([other(1, NOON)]).deps.trust, SHOP, { ...reach, over: () => true }), true);
  assert.equal(await hasHistory(kit([other(5, NOON)], 5).deps.trust, SHOP, reach), true, 'what came before was purged');
  assert.equal(await hasHistory(kit([other(1, NOON - DAY), other(4, NOON)]).deps.trust, SHOP, reach), true, 'something was lost in between');
  const old = kit([receipt(1, NOON - 20 * DAY), receipt(2, NOON - DAY)]).deps.trust;
  assert.deepEqual([await hasHistory(old, SHOP, reach, NOON - 7 * DAY), await hasHistory(old, SHOP, reach, NOON - 21 * DAY)], [true, false], 'only what was before the moment that is named');
});
