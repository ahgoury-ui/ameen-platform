/** The time of a call on the ledger, with a store and a ledger that fail once at each of the writes of a step and of the end. The whole telephone is in tools/tests/usage-calls.test.ts. Decision 0127. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope, type AuditEntry, type JsonObject, type KeyValueStore } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { Recounter, type LedgerRecord } from '@ameen/trust';
import { createRecords } from '../src/calls/record.js';
import { Steps, type StepsDeps } from '../src/calls/steps.js';
import { createCallTime } from '../src/calls/time.js';

const scope = tenantScope('demo-shop');
const SECOND = 1000;
const NONE = { alg: 'sha-256', value: '' } as LedgerRecord['hash'];

/** What anybody counts from these entries. */
function countOf(entries: readonly AuditEntry[]): number {
  const recounter = new Recounter();
  entries.forEach((entry, index) => recounter.add({ ledger: 'tenant/demo-shop', sequence: index + 1, previous: NONE, recordedAt: entry.occurredAt, kind: 'entry', body: entry as unknown as JsonObject, hash: NONE }));
  return Object.values(recounter.finish().open)[0]?.callMs ?? 0;
}

async function world() {
  const time = { now: Date.UTC(2027, 0, 10, 12) };
  const failing = { left: Infinity, how: 'before' as 'before' | 'after', reached: false };
  const writes = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    failing.left -= 1;
    if (failing.left !== -1) return write(...args);
    failing.reached = true;
    if (failing.how === 'after') await write(...args);
    throw new Error('the store failed once');
  };
  const { kv: inner } = new MemoryStore({ clock: { now: () => time.now } }).storage;
  const kv = { get: inner.get.bind(inner), list: inner.list.bind(inner), set: writes(inner.set.bind(inner)), delete: writes(inner.delete.bind(inner)), increment: writes(inner.increment.bind(inner)) } as KeyValueStore;
  const entries: AuditEntry[] = [];
  const now = (): number => time.now;
  const records = createRecords({ kv, now, crypto: cryptoRegistry, keys: { digest: async (_scope, _purpose, value) => `hmac-sha-256:${value}` } as Parameters<typeof createRecords>[0]['keys'] });
  const ledger = { append: writes(async (_scope: unknown, entry: AuditEntry) => void entries.push(entry)) } as unknown as Parameters<typeof createCallTime>[0]['ledger'];
  const say = [{ kind: 'say', text: 'your order', locale: 'en' }];
  const steps = new Steps({
    records, kv, now, crypto: cryptoRegistry, time: createCallTime({ ledger, clock: { now }, log: () => undefined }), usedUp: async () => false, wait: async () => undefined, onLimit: () => undefined, log: () => undefined,
    settings: { current: async () => ({ minutesPerDay: 60 }) }, mayCallModel: async () => true, erasures: {}, codes: {}, onSignedIn: async () => undefined,
    // The work on an answer takes three seconds, and they are ours.
    talk: { firstWords: async () => [], step: async () => ((time.now += 3 * SECOND), { say, patch: { said: say } }) },
  } as unknown as StepsDeps);
  await records.begin(scope, 'call', { sessionId: 's', locale: 'en', begun: now(), at: now(), step: 2, last: { step: 1, script: [] }, agreed: true, asked: 1, said: [], silent: 0, tries: 0 });
  /** As the provider does: what got no answer it asks again, five seconds later. */
  const asked = async (what: () => Promise<unknown>): Promise<void> => {
    for (let times = 0; ; times += 1) {
      try {
        return void (await what());
      } catch (error) {
        assert.ok(times < 3, String(error));
        time.now += 5 * SECOND;
      }
    }
  };
  return { time, failing, entries, asked, steps };
}

for (const how of ['before', 'after'] as const) {
  test(`a store that fails once at any write of a step or of the end of a call, ${how} it was written: the time is there once and whole, and our own work is not in it`, async () => {
    let [write, lost] = [0, 0];
    for (let more = true; more; write += 1) {
      const { time, failing, entries, asked, steps } = await world();
      Object.assign(failing, { left: write, how });
      time.now += 20 * SECOND;
      await asked(() => steps.step(scope, 'call', 2, { kind: 'words', text: 'hello', certainty: 0.9 }));
      time.now += 10 * SECOND;
      const before = entries.length;
      await asked(() => steps.over(scope, 'call'));
      // The last entry has no other after it that would have its time in it. Where it cannot be written, those ten seconds are free.
      const free = entries.length === before;
      await steps.over(scope, 'call');
      more = failing.reached;
      const count = countOf(entries);
      // Where the news of what the caller did was lost, it came five seconds later.
      lost += free ? 1 : 0;
      assert.ok(free ? more && count === 20 * SECOND : count === 30 * SECOND || (more && count === 35 * SECOND), `write ${write}: ${count}`);
    }
    assert.ok(write > 7, `only ${write} writes`);
    assert.equal(lost, how === 'before' ? 1 : 0);
  });
}
