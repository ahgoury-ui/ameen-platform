/** What the gateway keeps about a customer: given out and erased for them alone, and never back after an erasure. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, tenantScope, type ActionOutcome, type DataSubjectSource, type ErasurePort, type JsonObject } from '@ameen/kernel';
import { REFUND, connected, tokenOf, type Bench } from './fakes.js';

const SHOP = tenantScope('demo-shop');
const sourceOf = (made: Bench, name: string): DataSubjectSource => made.gateway.personal.find((source) => source.name === name) as DataSubjectSource;
const kept = (made: Bench): number => ['actions.requests', 'actions.pending', 'actions.persons'].reduce((sum, namespace) => sum + made.storage.rows('demo-shop', namespace).length, 0);

const collected = async (made: Bench, subjectId: string): Promise<JsonObject[]> => (await sourceOf(made, 'actions').collect(SHOP, subjectId)) as unknown as JsonObject[];

/** Marks an erasure by a counter, as trust does with an id. */
function marks(): ErasurePort & { erased: number } {
  const self = {
    erased: 0,
    stamp: async () => String(self.erased),
    holds: async (_scope: unknown, _subject: string, stamp: string) => {
      if (stamp !== String(self.erased)) throw new PlatformError(ErrorCodes.CONFLICT, 'erased since');
    },
  };
  return self;
}

test('a customer is given their requests and what waits for them, without the token, and an erasure removes exactly these', async () => {
  const made = await connected();
  await made.request();
  const asked = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' } });
  const token = tokenOf(asked);
  await made.request({ customer: { id: 'cust-8', authLevel: 'authenticated' } });
  const [mine, theirs] = [await collected(made, 'cust-7'), await collected(made, 'cust-8')];
  assert.deepEqual([mine.map(({ kind }) => kind).sort(), theirs.map(({ kind }) => kind)], [['request', 'request', 'waiting'], ['request']]);
  assert.equal(JSON.stringify(mine).includes(token), false);
  assert.ok(JSON.stringify(mine).includes('120.00'), 'with the arguments they gave');
  assert.equal(await sourceOf(made, 'actions').erase?.(SHOP, 'cust-7'), 3);
  assert.deepEqual(await sourceOf(made, 'actions').collect(SHOP, 'cust-7'), []);
  assert.deepEqual(await sourceOf(made, 'actions').collect(SHOP, 'cust-8'), theirs);
  const outcome = await made.confirm(token);
  assert.equal(outcome.status, 'failed', 'a yes to something that was erased is no yes');
  assert.equal(made.system.posts(), 0);
});

test('whoever uses the key of another customer\'s request is not given it, and cannot erase it', async () => {
  const made = await connected();
  const first = await made.request({ idempotencyKey: 'key-of-7' });
  const other = await made.request({ idempotencyKey: 'key-of-7', customer: { id: 'cust-8', authLevel: 'authenticated' } });
  assert.equal(other.status, 'failed');
  assert.deepEqual(await sourceOf(made, 'actions').collect(SHOP, 'cust-8'), []);
  assert.equal(await sourceOf(made, 'actions').erase?.(SHOP, 'cust-8'), 0);
  assert.deepEqual(await made.request({ idempotencyKey: 'key-of-7' }), first, 'it is still there for whom it is about');
});

test('an erasure before any call to the store of a request leaves nothing of it, and what was changed has its receipt', async () => {
  for (const approve of [false, true]) {
    let moments = 0;
    for (let at = 1; ; at += 1) {
      const erasures = marks();
      const made = await connected({ gateway: { erasures } });
      if (approve) {
        made.policy.answer = () => 'allow';
        made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
      }
      let seen = 0;
      made.storage.intercept = async () => {
        if ((seen += 1) !== at) return;
        erasures.erased += 1;
        await sourceOf(made, 'actions').erase?.(SHOP, 'cust-7');
      };
      const outcome: ActionOutcome = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' } });
      if (seen < at) break;
      moments += 1;
      // Before its first call to the store the request has no stamp yet: it is one of somebody who came back.
      if (at > 1) assert.equal(kept(made), 0, `before call ${at}: ${JSON.stringify(outcome)}`);
      assert.equal(made.system.posts(), made.ledger.receipts.filter(({ outcome: how }) => how === 'executed').length);
    }
    assert.ok(moments >= 5, String(moments));
  }
});

test('a change whose outcome nobody knows is given out, and says why it stays', async () => {
  const made = await connected();
  const unfinished = sourceOf(made, 'unfinished-actions');
  assert.match(String(unfinished.retainedBecause), /outcome nobody knows/);
  assert.equal(unfinished.erase, undefined);
  assert.deepEqual(await unfinished.collect(SHOP, 'cust-7'), []);
});

test('a request whose record cannot be written leaves no note about the customer behind, and one that is there keeps its note', async () => {
  const made = await connected();
  const noted = (): number => made.storage.rows('demo-shop', 'actions.persons').length;
  made.storage.failing = (call, where) => call === 'kv.set' && where === 'actions.requests';
  const refused = await made.request({ idempotencyKey: 'key-a' });
  assert.equal(refused.status, 'failed');
  made.storage.failing = undefined;
  assert.deepEqual([noted(), made.storage.rows('demo-shop', 'actions.requests').length], [0, 0], 'a name that leads to nothing is not kept');
  assert.equal(made.system.posts(), 0);

  // The same key again, while its record is there: the record keeps the note it is found by.
  assert.equal((await made.request({ idempotencyKey: 'key-b' })).status, 'executed');
  made.storage.failing = (call, where) => call === 'kv.set' && where === 'actions.requests';
  await made.request({ idempotencyKey: 'key-b' });
  made.storage.failing = undefined;
  assert.deepEqual([noted(), (await collected(made, 'cust-7')).length], [1, 1]);

  // The store away altogether: nothing can be taken back, and the refusal is still a refusal.
  made.storage.failing = (call, where) => where === 'actions.requests' || call === 'kv.delete';
  assert.equal((await made.request({ idempotencyKey: 'key-c' })).status, 'failed');
});
