/** What the engine keeps about a customer: found by them, and never kept before it can be found. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { createPeople } from '../src/people.js';
import { openSession } from '../src/session.js';
import { harness } from './harness.js';

const SHOP = tenantScope('demo-shop');
const collected = async (h: ReturnType<typeof harness>): Promise<JsonObject[]> => (await h.runtime.personal.source.collect(SHOP, 'cust-7')) as unknown as JsonObject[];

test('a turn whose place or index cannot be written is not taken in, and nothing that no request would find stays', async () => {
  let failed = 0;
  for (let at = 1; at <= 6; at += 1) {
    const h = harness();
    h.storage.countNotes = true;
    h.storage.failAt = h.storage.writes + at;
    h.storage.failHow = 'once';
    const { response } = await h.tell('where is ab-1001').catch(() => ({ response: undefined }));
    h.storage.failAt = undefined;
    if (response?.status !== 'answered') failed += 1;
    const found = await collected(h);
    const sessions = (await h.storage.kv.list(SHOP, 'runtime.sessions')).items.filter(({ value }) => (value as { active?: unknown }).active === undefined && ((value as { last?: string }).last !== undefined));
    if (sessions.length > 0) assert.ok(found.some(({ kind }) => kind === 'session'), `write ${at}: a session nobody finds`);
    // The customer is served with the next message.
    h.clock.advance(120_000);
    assert.equal((await h.tell('where is ab-1001')).response.status, 'answered', `write ${at}`);
    assert.ok((await collected(h)).some(({ kind }) => kind === 'session'));
    await h.runtime.personal.source.erase?.(SHOP, 'cust-7');
    // An empty place for an answer names nobody and holds nothing.
    for (const namespace of ['runtime.sessions', 'runtime.results', 'runtime.person_sessions', 'runtime.person_turns']) assert.deepEqual((await h.storage.kv.list(SHOP, namespace)).items.filter(({ value }) => namespace !== 'runtime.results' || Object.keys(value as object).length > 0), [], `${namespace} after write ${at}`);
  }
  assert.ok(failed >= 3, String(failed));
});

test('an erasure that stopped half-way finds the answers when it is asked for again, though a message came in between', async () => {
  const h = harness();
  assert.equal((await h.tell('where is ab-1001')).response.status, 'answered');
  const { kv, events } = h.storage;
  const answers = async (): Promise<number> => (await kv.list(SHOP, 'runtime.results')).items.filter(({ value }) => (value as JsonObject)['response'] !== undefined).length;
  assert.equal(await answers(), 1);
  const sessionKey = (await kv.list(SHOP, 'runtime.sessions')).items[0]?.key as string;
  // The person is being erased: the session is gone, and then the store failed.
  await kv.delete(SHOP, 'runtime.sessions', sessionKey);
  const people = createPeople({ kv, events, crypto: cryptoRegistry, sessionMs: 86_400_000, erasures: { stamp: async () => 'before', holds: async () => Promise.reject(new Error('this person is being erased')) } });
  const session = openSession({ kv, crypto: cryptoRegistry, now: () => h.clock.now(), holder: 'node', leaseMs: 60_000, sessionMs: 86_400_000 }, SHOP, sessionKey);
  await assert.rejects(people.enter(SHOP, { customerId: 'cust-7', session, turnId: 'turn_next', stamp: 'before' }), /being erased/);
  assert.equal(await answers(), 1, 'nobody has erased it yet');
  await people.source.erase?.(SHOP, 'cust-7');
  assert.equal(await answers(), 0);
  assert.deepEqual((await kv.list(SHOP, 'runtime.person_sessions')).items, []);
});
