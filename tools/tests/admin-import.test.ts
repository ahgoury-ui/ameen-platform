/** An import of a bundle that is cut off, or meets a change of somebody else's: what is in force afterwards, and how one goes on. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { SETTINGS, SHOP, furnish, reply } from './admin-tenant.js';

const PARTS = 13;
const WRITES = /^(kv\.(set|delete)|documents\.(put|delete)|events\.append|directory\.(bind|unbind)|jobs\.enqueue)$/;
const scope = tenantScope(SHOP);

interface Two {
  readonly world: AdminWorld;
  /** The tenant as it was at first, and as it is with something in every part. All parts differ. */
  readonly plain: string;
  readonly full: string;
  before: Before;
  /** As if time went by: one person may only ask so often in a minute. */
  wait(ms: number): void;
  /** Asks for a bundle by its digest, or for what was in force before, lets a second person approve it, and applies it. The status of that. */
  bring(digest?: string): Promise<number>;
  /** The parts that are not as in this bundle. */
  differs(digest: string): Promise<string[]>;
}

async function twoStates(t: TestContext): Promise<Two> {
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const two = { before: () => undefined, wait: (ms: number) => void (ahead += ms) } as unknown as Two;
  const records = new Map<string, string>();
  const world = await adminWorld(t, { settings: SETTINGS, claims, server: { clock: { now }, transport: async () => reply, txt: async (name) => [records.get(name) ?? ''], environment: { 'demo-shop_KEY': 'very-secret-value' }, wrapStore: watched((call, args) => two.before(call, args)) } });
  const { ok, ask, staff } = world;
  const keep = async (): Promise<string> => (await ok(SHOP, 'demo-admin', '/bundle', { body: { bundle: (await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} })).bundle } })).digest;
  const plain = await keep();
  await furnish(world);
  const { challenge } = await ok(SHOP, 'demo-admin', '/hosts/challenge', { body: { host: 'chat.demo-shop.example' } });
  records.set(challenge.record, challenge.value);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-admin-2', '/hosts/changes', { action: 'bind', host: 'chat.demo-shop.example' });
  await world.twoPeople(SHOP, 'demo-admin', 'demo-admin-2', '/issuers/changes', { config: { ...staff.issuer(SHOP), audiences: [...staff.issuer(SHOP).audiences, 'second'] } as unknown as JsonObject });
  await ok(SHOP, 'demo-admin', '/bundle/export', { body: {} });
  return Object.assign(two, {
    world, plain, full: await keep(),
    async bring(digest?: string) {
      const asked = await ask(SHOP, 'demo-admin', digest === undefined ? '/bundle/rollback' : '/bundle/changes', { body: { reason: 'for the test', ...(digest === undefined ? {} : { digest }) } });
      assert.equal(asked.status, 200, asked.text);
      const { id } = asked.json.change;
      await ok(SHOP, 'demo-admin-2', `/changes/${id}/decision`, { body: { approve: true } });
      return (await ask(SHOP, 'demo-admin', `/changes/${id}/apply`, { body: {} })).status;
    },
    differs: async (digest: string) => (await ok(SHOP, 'demo-admin', '/bundle/compare', { body: { digest } })).items.map(({ part }: { part: string }) => part),
  });
}

test('an import that is cut off at any write is completed by asking again, and undone by going back to what was there before the first try', { timeout: 10 * 60_000 }, async (t) => {
  const two = await twoStates(t);
  const { full, plain, bring, differs } = two;
  assert.equal((await differs(plain)).length, PARTS, 'every part is changed by it');
  // Nothing takes back a text that people agreed to: that stays, and everything else goes.
  assert.equal(await bring(plain), 200);
  assert.deepEqual(await differs(plain), ['consent']);

  const begins = (call: string, args: readonly any[]): boolean => call === 'events.append' && args[2].some(({ data }: any) => data?.body?.type === 'approval.applying');
  let [written, counting] = [0, false];
  two.before = (call, args) => {
    counting ||= begins(call, args);
    if (counting && WRITES.test(call)) written += 1;
  };
  assert.equal(await bring(full), 200);
  two.before = () => undefined;
  assert.deepEqual(await differs(full), []);
  const reached = new Set<number>();
  // As if the process ended at the n-th write: that one and all after it fail, also those that would say that it failed.
  const cutAt = async (n: number, digest: string): Promise<void> => {
    let count = 0;
    let applying = false;
    two.before = (call, args) => {
      applying ||= begins(call, args);
      if (applying && WRITES.test(call) && (count += 1) >= n) throw new Error('the process ended');
    };
    const status = await bring(digest);
    two.before = () => undefined;
    assert.ok(status >= 500, `write ${n}: ${status}`);
    reached.add((await differs(digest)).length);
  };
  const imports = async (): Promise<string> => (await two.world.ok(SHOP, 'demo-admin', '/bundle/history')).items[0].changeId;
  let known = '';
  const begun = async (): Promise<boolean> => (await imports()) !== known;
  const step = Math.max(1, Math.floor(written / 90));
  for (let n = 4; n < written - 2; n += step) {
    two.wait(5_000);
    assert.equal(await bring(plain), 200);
    known = await imports();
    await cutAt(n, full);
    if (n % 2 === 0) {
      assert.equal(await bring(full), 200, `write ${n}: again`);
      assert.deepEqual(await differs(full), [], `write ${n}: again`);
    }
    if (!(await begun())) {
      assert.deepEqual(await differs(plain), ['consent'], `write ${n}: nothing was begun`);
      continue;
    }
    assert.equal(await bring(), 200, `write ${n}: back`);
    assert.deepEqual(await differs(plain), ['consent'], `write ${n}: back`);
  }
  t.diagnostic(`${written} writes, cut at every ${step}; parts left to do: ${[...reached].sort((a, b) => a - b).join(' ')}`);
  for (let left = 1; left < PARTS; left += 1) assert.ok(reached.has(left), `cut off with ${left} parts to go`);
});

test('what stays on purpose does not hide that something else is not as wanted', async (t) => {
  const two = await twoStates(t);
  const { store } = two.world.server.modules;
  // Consent is kept, and in the moment the last part is written somebody changes one that was done before.
  let changed = false;
  two.before = async (call, [, namespace]) => {
    if (call !== 'kv.set' || namespace !== 'identity.assignments' || changed) return;
    changed = true;
    const [first] = (await store.storage.kv.list(scope, 'identity.agents')).items;
    assert.ok(first);
    await store.storage.kv.set(scope, 'identity.agents', first.key, { ...(first.value as object), status: 'active' });
  };
  assert.equal(await two.bring(two.plain), 409);
  assert.ok(changed);
  assert.deepEqual((await two.differs(two.plain)).filter((part) => part !== 'consent'), ['agents']);
  two.before = () => undefined;
  assert.equal(await two.bring(two.plain), 200);
});

test('retention through a bundle is made as its own change is: over the schedule that was seen, and with a purge at once', async (t) => {
  const two = await twoStates(t);
  const { store } = two.world.server.modules;
  let queued = 0;
  let meddled = false;
  two.before = async (call, args) => {
    if (call === 'jobs.enqueue' && String(args[1]?.queue).includes('purge')) queued += 1;
    // After the look at what is in force, and before the schedule is written.
    if (call !== 'events.append' || meddled || !JSON.stringify(args[2]).includes('config.bundle.applying')) return;
    meddled = true;
    const [entry] = (await store.storage.kv.list(scope, 'trust.state', { prefix: 'retention' })).items;
    assert.ok(entry);
    await store.storage.kv.set(scope, 'trust.state', entry.key, { ...(entry.value as object), rules: { ledger: 3000 } });
  };
  assert.equal(await two.bring(two.plain), 409);
  assert.ok(meddled);
  assert.deepEqual((await two.world.ok(SHOP, 'demo-privacy', '/retention')).schedule.rules, { ledger: 3000 }, 'the newer one stays');
  assert.equal(await two.bring(two.plain), 200);
  assert.ok(queued > 0);
});
