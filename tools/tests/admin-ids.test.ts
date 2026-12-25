/** What two people decided about a tenant is about that tenant: not about the next one with its id, and not twice. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { platformScope, tenantScope, withTenant, type JsonObject, type TenantId } from '@ameen/kernel';
import { LEDGER_STREAM } from '@ameen/trust';
import { PLATFORM, adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { QUIET, SETTINGS, SHOP, furnish, reply, type Bundle } from './admin-tenant.js';

const AT = `/platform/tenants/${SHOP}`;

interface Life {
  readonly world: AdminWorld;
  known(): Promise<any>;
  put(tenant: JsonObject, version?: number): Promise<number>;
  record(): Promise<JsonObject>;
  erase(): Promise<void>;
  /** Asks for a change and lets the second person approve it. Nobody carries it out. */
  approved(path: string, body: JsonObject): Promise<string>;
  apply(id: string): Promise<number>;
  wait(ms: number): void;
  /** Looks at every call to the store. */
  before: Before;
}

async function lifeOf(t: TestContext): Promise<Life> {
  let ahead = 0;
  const life = { before: () => undefined } as { before: Before };
  const now = (): number => Date.now() + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const world = await adminWorld(t, { claims, settings: SETTINGS, server: { clock: { now }, transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' }, wrapStore: watched((call, args) => life.before(call, args)) } });
  const { ok, ask, twoPeople } = world;
  const known = (): Promise<any> => ok(PLATFORM, 'demo-owner', AT);
  const record = async (): Promise<JsonObject> => (({ id: _id, createdAt: _c, updatedAt: _u, ...rest }) => rest)((await known()).tenant);
  const put = async (tenant: JsonObject, version?: number): Promise<number> => (await ask(PLATFORM, 'demo-owner', AT, { method: 'PUT', body: { tenant, version: version ?? (await known()).version } })).status;
  return Object.assign(life, {
    world, known, record, put,
    wait: (ms: number) => void (ahead += ms),
    async erase(): Promise<void> {
      assert.equal(await put({ ...(await record()), status: 'suspended' }), 200);
      ahead += QUIET;
      await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${AT}/erase`, { version: (await known()).version });
    },
    async approved(path: string, body: JsonObject) {
      const { change } = await ok(PLATFORM, 'demo-owner', path, { body: { reason: 'for the tenant of today', ...body } });
      await ok(PLATFORM, 'demo-owner-2', `/platform/changes/${change.id}/decision`, { body: { approve: true } });
      return change.id;
    },
    apply: async (id: string) => (await ask(PLATFORM, 'demo-owner', `/platform/changes/${id}/apply`, { body: {} })).status,
  });
}

test('what was approved for a tenant is not carried out on a later one with the same id', async (t) => {
  const life = await lifeOf(t);
  const { world, record, put, erase, approved, apply } = life;
  const { ok, staff } = world;
  const { store, identity } = world.server.modules;
  const first = await record();
  const changes = [
    await approved(`${AT}/identity`, { change: 'assign-host', host: 'pay.old-customer.example' }),
    await approved(`${AT}/identity`, { change: 'set-issuer', config: { ...(staff.issuer(SHOP) as unknown as JsonObject), issuer: 'https://staff.old-customer.example' } }),
    await approved(`${AT}/identity`, { change: 'release-host', host: `${SHOP}.localhost` }),
  ];
  await store.storage.events.trim(tenantScope(SHOP), LEDGER_STREAM, 4);
  changes.push(await approved(`${AT}/ledger/recovery`, { state: (await ok(PLATFORM, 'demo-owner', `${AT}/ledger`)).damage.state }));
  await erase();
  assert.equal(await put({ ...first, displayName: 'Another organisation', status: 'provisioning' }, 0), 200);
  const { tenant } = await life.known();
  for (const id of changes) assert.equal(await apply(id), 409, id);
  await withTenant(tenant, async () => {
    assert.deepEqual([await identity.hosts.list(tenantScope(SHOP)), await identity.issuers.list(tenantScope(SHOP))], [[], []]);
  });
  // Nor is one approved for it that waits for a decision still approved by anybody.
  const { change } = await ok(PLATFORM, 'demo-owner', `${AT}/identity`, { body: { change: 'assign-host', host: 'new.example', reason: 'for this one' } });
  await erase();
  assert.equal(await put({ ...first, status: 'provisioning' }, 0), 200);
  assert.equal((await world.ask(PLATFORM, 'demo-owner-2', `/platform/changes/${change.id}/decision`, { body: { approve: true } })).status, 409);
});

test('a bundle is restored into the empty place it was approved for, and a tenant that was in service never becomes one', async (t) => {
  const life = await lifeOf(t);
  const { world, record, put, erase, approved, apply } = life;
  const { ok, ask } = world;
  const first = await record();
  for (const status of ['provisioning', 'deleted']) assert.ok((await put({ ...first, status })) >= 400, `active to ${status}`);
  assert.equal(await put({ ...first, status: 'suspended' }), 200);
  assert.equal(await put({ ...first, status: 'provisioning' }), 409);
  assert.equal(await put(first), 200);

  const { bundle } = (await ok(PLATFORM, 'demo-owner', `${AT}/export`, { body: {} })) as { bundle: Bundle };
  await erase();
  const early = await approved(`${AT}/restore`, { bundle });
  assert.equal(await put({ ...first, displayName: 'Another organisation', status: 'provisioning' }, 0), 200);
  assert.equal(await apply(early), 409, 'another tenant is being made there');
  // The place is empty again, but not the one that was looked at.
  const second = await approved(`${AT}/restore`, { bundle });
  await erase();
  assert.equal(await apply(second), 404, 'its bundle went with the tenant');
  assert.equal((await ask(PLATFORM, 'demo-owner', AT)).status, 404);
  assert.equal(await apply(await approved(`${AT}/restore`, { bundle })), 200);
});

test('the note of an erasure lets one ledger begin again, that of the tenant made next, and no other emptied one', async (t) => {
  const life = await lifeOf(t);
  const { world, record, put, erase } = life;
  const { store } = world.server.modules;
  const first = await record();
  await erase();
  assert.equal(await put({ ...first, status: 'provisioning' }, 0), 200);
  const begun = await store.storage.events.read(tenantScope(SHOP), LEDGER_STREAM);
  assert.equal((begun[0]?.data as { kind: string }).kind, 'recovery');
  // Somebody with access to the database empties the ledger; the next everyday change must not sign for that.
  let asked = 0;
  life.before = (call, [scope, stream, events]) => {
    if (scope?.tenantId !== SHOP || stream !== LEDGER_STREAM) return undefined;
    if (call === 'events.append' && events.some(({ data }: any) => data.kind === 'recovery')) asked += 1;
    return call === 'events.bounds' ? { instead: { last: 0, firstRetained: 1 } } : call === 'events.read' ? { instead: [] } : undefined;
  };
  assert.equal(await put({ ...first, displayName: 'Renamed', status: 'provisioning' }), 200);
  assert.equal(asked, 0, 'the note was used up');
});

test('a creation that is cut off before its ledger began is finished by the next change of the record; an erasure that is cut off is no reason to begin', async (t) => {
  const life = await lifeOf(t);
  const { world, record, put } = life;
  const { store } = world.server.modules;
  const first = await record();
  const breakAt = (name: string, when: (args: readonly any[]) => boolean = () => true): void => {
    life.before = (call, args) => {
      if (call === name && when(args)) throw new Error('the process ended');
    };
  };
  // The write of `deleted` loses: nothing was erased, so nothing says that it was.
  assert.equal(await put({ ...first, status: 'suspended' }), 200);
  life.wait(QUIET);
  const { version } = await life.known();
  const [one, two] = [await life.approved(`${AT}/erase`, { version }), await life.approved(`${AT}/erase`, { version })];
  breakAt('tenants.put', ([, tenant]) => tenant.status === 'deleted');
  assert.equal(await life.apply(one), 500);
  const notes = async (): Promise<number> => (await store.storage.documents.query(tenantScope(PLATFORM), 'control.erased')).items.length;
  assert.equal(await notes(), 0);
  // It wins, and the process ends right after it: asked for again, it goes on.
  breakAt('tenants.erase');
  assert.equal(await life.apply(two), 500);
  life.before = () => undefined;
  assert.equal((await life.known()).tenant.status, 'deleted');
  assert.equal(await put(first), 409, 'nobody puts it back into service');
  assert.equal(await life.apply(await life.approved(`${AT}/erase`, { version: (await life.known()).version })), 200);

  breakAt('events.append', ([scope, stream]) => scope.tenantId === SHOP && stream === LEDGER_STREAM);
  assert.equal(await put({ ...first, status: 'provisioning' }, 0), 500);
  life.before = () => undefined;
  assert.equal(await put({ ...first, status: 'provisioning' }), 200);
  assert.equal(((await store.storage.events.read(tenantScope(SHOP), LEDGER_STREAM))[0]?.data as { kind: string }).kind, 'recovery');
});

test('whichever step of a beginning fails, the next change of the record finishes it once, and an emptied ledger is never signed as a new one', async (t) => {
  const kindOf = (events: any): string | undefined => events?.[0]?.data?.kind;
  /** Every write of a creation after an erasure, in its order. The last one is lost after the ledger began. */
  const steps: Readonly<Record<string, (call: string, args: readonly any[]) => boolean>> = {
    'the note is given to the tenant': (call, [, collection, , value]) => call === 'documents.put' && collection === 'control.erased' && value.done === undefined,
    'the record': (call) => call === 'tenants.put',
    'the beginning': (call, [, , events]) => call === 'events.append' && kindOf(events) === 'recovery',
    'what is remembered of it': (call, [, namespace, key]) => call === 'kv.set' && namespace === 'trust.state' && key === 'ledger.checkpoint',
    'the note is used up': (call, [, collection, , value]) => call === 'documents.put' && collection === 'control.erased' && value.done === true,
  };
  for (const [step, isIt] of Object.entries(steps)) {
    const life = await lifeOf(t);
    const { world, record, put, erase } = life;
    const { store, trust } = world.server.modules;
    const wanted = { ...(await record()), status: 'provisioning' };
    await erase();
    let [failed, begun] = [0, 0];
    life.before = (call, args) => {
      if (call === 'events.append' && kindOf(args[2]) === 'recovery') begun += 1;
      if (!isIt(call, args)) return;
      failed += 1;
      throw new Error('the process ended');
    };
    assert.equal(await put(wanted, 0), 500, step);
    assert.equal(failed, 1, step);
    const known = (await store.platform.tenants.get(platformScope(), SHOP as TenantId)) !== undefined;
    const emptied = step === 'the note is used up';
    /** Somebody with access to the database empties the ledger. */
    const empty: Before = (call, [scope, stream, events]) => {
      if (call === 'events.append' && kindOf(events) === 'recovery') begun += 1;
      if (scope?.tenantId !== SHOP || stream !== LEDGER_STREAM) return undefined;
      return call === 'events.bounds' ? { instead: { last: 0, firstRetained: 1 } } : call === 'events.read' ? { instead: [] } : undefined;
    };
    begun = 0;
    if (emptied) {
      life.before = empty;
      assert.equal(await put(wanted), 200, step);
      assert.equal(begun, 0, 'nothing is signed over it');
      const { tenant } = await life.known();
      assert.equal(await withTenant(tenant, async () => (await trust.ledger.damage(tenantScope(SHOP))).damaged), true, 'it is damage');
      life.before = () => undefined;
    } else {
      life.before = (call, args) => void (call === 'events.append' && kindOf(args[2]) === 'recovery' && (begun += 1));
      assert.equal(await put(wanted, known ? undefined : 0), 200, step);
      assert.equal(begun, step === 'what is remembered of it' ? 0 : 1, step);
    }
    const { tenant } = await life.known();
    const { ok, recoveries } = await withTenant(tenant, () => trust.ledger.verify(tenantScope(SHOP)));
    assert.deepEqual([ok, recoveries], [true, 1], step);
    life.before = empty;
    begun = 0;
    assert.equal(await put({ ...wanted, displayName: 'Renamed' }), 200, step);
    assert.equal(begun, 0, `${step}: and not later either`);
  }
});

test('a restore whose request was made, and whose bundle was not marked for it any more, is still decided on and carried out', async (t) => {
  const life = await lifeOf(t);
  const { world, erase, apply } = life;
  const { ok, ask } = world;
  const { bundle } = (await ok(PLATFORM, 'demo-owner', `${AT}/export`, { body: {} })) as { bundle: Bundle };
  await erase();
  life.before = (call, [, collection, , value]) => {
    if (call === 'documents.put' && collection === 'control.bundles' && value.changes.length > 0) throw new Error('the process ended');
  };
  assert.equal((await ask(PLATFORM, 'demo-owner', `${AT}/restore`, { body: { bundle, reason: 'it comes back' } })).status, 500);
  life.before = () => undefined;
  const { items: [change] } = await ok(PLATFORM, 'demo-owner', '/platform/changes?status=pending');
  life.wait(2 * 60 * 60_000);
  await world.server.modules.controlPlane.tidy();
  assert.ok((await ok(PLATFORM, 'demo-owner-2', `/platform/changes/${change.id}`)).content.wanted.tenant);
  await ok(PLATFORM, 'demo-owner-2', `/platform/changes/${change.id}/decision`, { body: { approve: true } });
  assert.equal(await apply(change.id), 200);
});

test('a bundle that waits with the platform goes when it was used, refused or run out, and with the tenant', async (t) => {
  const life = await lifeOf(t);
  const { world, record, put, erase, apply } = life;
  const { ok, ask } = world;
  const { store, controlPlane } = world.server.modules;
  const kept = async (): Promise<number> => (await store.storage.documents.query(tenantScope(PLATFORM), 'control.bundles')).items.length;
  const { bundle } = (await ok(PLATFORM, 'demo-owner', `${AT}/export`, { body: {} })) as { bundle: Bundle };
  const first = await record();
  assert.equal((await ask(PLATFORM, 'demo-owner', `${AT}/restore`, { body: { bundle, reason: 'there is one already' } })).status, 409);
  assert.equal(await kept(), 0, 'refused at once');
  await erase();
  const wish = (): Promise<any> => ok(PLATFORM, 'demo-owner', `${AT}/restore`, { body: { bundle, reason: 'it comes back' } });
  const [one, two] = [await wish(), await wish()];
  assert.equal(await kept(), 1);
  await ok(PLATFORM, 'demo-owner-2', `/platform/changes/${one.change.id}/decision`, { body: { approve: false } });
  assert.equal(await kept(), 1, 'the other request still needs it');
  assert.ok((await ok(PLATFORM, 'demo-owner', `/platform/changes/${two.change.id}`)).content.wanted.tenant);
  life.wait(8 * 86_400_000);
  await controlPlane.tidy();
  assert.equal(await kept(), 0, 'both are over');
  assert.equal((await ok(PLATFORM, 'demo-owner', `/platform/changes/${two.change.id}`)).content, undefined, 'a request that is over is still shown, without it');
  await wish();
  assert.equal(await put({ ...first, status: 'provisioning' }, 0), 200);
  await erase();
  assert.equal(await kept(), 0, 'erased with the tenant');
  assert.equal(await apply(await life.approved(`${AT}/restore`, { bundle })), 200);
  assert.equal(await kept(), 0, 'used');
  assert.equal((await world.server.modules.trust.ledger.verify(platformScope())).ok, true);
});

test('what the platform still holds of an erased tenant is what the guide names, and nothing its customers or staff wrote', async (t) => {
  const life = await lifeOf(t);
  const { world } = life;
  const { storage } = world.server.modules.store;
  await furnish(world);
  await world.ok(PLATFORM, 'demo-owner', AT + '/export', { body: {} });
  await life.erase();
  const scope = tenantScope(PLATFORM);
  const places = new Set<string>();
  const names = async (kind: 'kv' | 'documents' | 'events' | 'jobs' | 'vectors'): Promise<readonly string[]> => (await storage.holdings.list(scope, kind, { limit: 1000 })).items;
  const held = async (place: string, value: unknown): Promise<void> => {
    const text = JSON.stringify(value);
    if (text.includes(SHOP)) places.add(place);
    for (const own of ['former-colleague', 'shop-system', 'www.demo-shop.example', 'cust-1']) assert.equal(text.includes(own), false, `${place} holds ${own}`);
  };
  for (const name of await names('kv')) for (const { key, value } of (await storage.kv.list(scope, name, { limit: 1000 })).items) await held(`kv ${name}`, [key, value]);
  for (const name of await names('documents')) for (const { id, value } of (await storage.documents.query(scope, name, { limit: 1000 })).items) await held(`documents ${name}`, [id, value]);
  for (const name of await names('events')) for (const event of await storage.events.read(scope, name, { limit: 1000 })) await held(`events ${name}`, event);
  assert.deepEqual([...places].sort(), ['documents control.erased', 'documents policy.changes', 'events trust.ledger']);
});
