/** What the engine keeps about a customer: found by them, and never kept before it can be found. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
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
