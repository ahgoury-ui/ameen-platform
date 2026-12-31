/**
 * The store stops at every single write of a message, in three ways. The message comes again, and
 * then another one. However it went, the count of the ledger has the message once when the customer
 * was answered without waiting for us, not at all when its turn had to be taken up, never twice;
 * and the conversation is begun by exactly one of the turns.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry, JsonObject } from '@ameen/kernel';
import { Recounter, type Figures, type LedgerRecord } from '@ameen/trust';
import { harness, type FailHow } from '../../packages/agent-runtime/tests/harness.js';

const NONE = { alg: 'sha-256', value: '' } as LedgerRecord['hash'];
const ORDER = 'where is order ab-1001';

export function figuresOf(entries: readonly AuditEntry[]): Figures {
  const recounter = new Recounter();
  entries.forEach((entry, index) => recounter.add({ ledger: 'tenant/demo-shop', sequence: index + 1, previous: NONE, recordedAt: entry.occurredAt, kind: 'entry', body: entry as unknown as JsonObject, hash: NONE }));
  const [figures] = Object.values(recounter.finish().open);
  assert.ok(figures);
  return figures;
}

/** The first message with the store failing at one write, the message once more, and another message. */
async function run(write: number, how: FailHow) {
  const h = harness();
  h.storage.failAt = h.storage.writes + write;
  h.storage.failHow = how;
  const first = await h.tell(ORDER, { idempotencyKey: 'm-1' });
  const reached = h.storage.writes >= (h.storage.failAt ?? 0);
  h.storage.failAt = undefined;
  h.clock.advance(120_001);
  const other = h.node({ nodeId: 'node-2' });
  const again = await h.tell(ORDER, { idempotencyKey: 'm-1' }, other);
  const second = await h.tell(ORDER, { idempotencyKey: 'm-2' }, other);
  assert.equal(second.response.status, 'answered');
  return { figures: figuresOf(h.ledger), first: first.response, again: again.response, reached };
}

for (const how of ['down', 'once', 'after'] as const) {
  test(`every write of a message, where the store ${how === 'down' ? 'stays away' : how === 'once' ? 'fails once' : 'takes it and says that it did not'}`, async () => {
    let free = 0;
    let write = 1;
    for (; ; write += 1) {
      const { figures, first, again, reached } = await run(write, how);
      const answered = first.status === 'answered';
      // A delivery that never became a turn leaves the next one to be it. The same turn again is one that was taken up.
      const counts = answered || again.turnId !== first.turnId ? 1 : 0;
      free += 1 - counts;
      assert.deepEqual([figures.turns, figures.messages['web'], figures.conversations], [1 + counts, 1 + counts, 1], `${how} at write ${write}: ${first.status}, then ${again.status}`);
      if (!reached) break;
    }
    assert.ok(write > 8, `only ${write} writes were tried`);
    assert.ok(free > 0, 'no stop left a turn to take up');
  });
}
