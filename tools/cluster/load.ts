/** Customers who go on talking while pods come and go, and what became of every message. */
import assert from 'node:assert/strict';
import { tenantScope } from '@ameen/kernel';
import type { PlatformServer } from '@ameen/server';
import { Client, orderOf, pause, type Shop } from '../tests/rolling-nodes.js';

export const TENANT = 'demo-clinic';

export interface Traffic {
  /** Messages answered so far. */
  answered(): number;
  /** Who still has a question open says yes to it, and all end. Rejects when a message was refused for good, or never answered. */
  end(): Promise<{ readonly sent: number; readonly retries: number; readonly longest: number }>;
}

/**
 * Each customer has a question that waits. Every second one leaves it open until the end; the others say
 * yes at some moment and go on asking for the order. Nobody does both: a new message takes the question back.
 */
export async function startTraffic(count: number, from: number, port: number, token: (customer: string) => string): Promise<Traffic> {
  const clients = Array.from({ length: count }, (_, at) => new Client({ at: from + at, ports: [port], tenant: TENANT, token: token(`cust-${from + at}`) }));
  // What matters is the wait while something happens to the pods, not the first words.
  const questions = await Promise.all(clients.map(async (client) => {
    await client.open();
    return client.askToCancel();
  }));
  for (const client of clients) client.longest = 0;
  let going = true;
  // The first fault ends all of them, and is told at the end.
  let fault: unknown;
  const talking = clients.map(async (client, at) => {
    const silent = at % 2 === 1;
    const until = Date.now() + Math.random() * 8000;
    while (going && fault === undefined && (silent || Date.now() < until)) await pause(100);
    await client.confirm(questions[at] ?? '');
    while (going && fault === undefined) {
      await client.look();
      await pause(100 + Math.random() * 200);
    }
  }).map((one) => one.catch((error: unknown) => void (fault ??= error)));
  const answers = (): readonly (Record<string, unknown> | undefined)[] => clients.flatMap(({ turns }) => [...turns.values()]);
  return {
    answered: () => answers().filter((reply) => reply !== undefined).length,
    async end() {
      going = false;
      await Promise.all(talking);
      if (fault !== undefined) throw fault;
      const all = answers();
      assert.ok(all.every((reply) => reply !== undefined), 'a message has no answer');
      assert.equal(new Set(all.map((reply) => reply?.['turnId'])).size, all.length, 'one turn for each message');
      return { sent: all.length, retries: clients.reduce((sum, { retries }) => sum + retries, 0), longest: Math.round(Math.max(...clients.map(({ longest }) => longest))) };
    },
  };
}

/** Each order was cancelled once, at the shop and on record, and the ledger holds. */
export async function checkCancelled({ modules }: PlatformServer, shop: Shop, count: number): Promise<void> {
  assert.deepEqual([...shop.cancelled].sort(), Array.from({ length: count }, (_, at) => [orderOf(`cust-${at}`), 1]).sort());
  const scope = tenantScope(TENANT);
  let [after, executed] = [0, 0];
  for (;;) {
    const { records } = await modules.trust.ledger.read(scope, { afterSequence: after, limit: 1000 });
    executed += records.filter(({ kind, body }) => kind === 'receipt' && body['requestedActionId'] === 'orders.cancel_order' && body['outcome'] === 'executed').length;
    const last = records.at(-1)?.sequence;
    if (last === undefined) break;
    after = last;
  }
  assert.equal(executed, count, 'one receipt for each cancellation');
  assert.equal((await modules.trust.ledger.verify(scope)).ok, true);
}
