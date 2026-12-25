/** The control plane on PostgreSQL with row-level security: a tenant is exported, erased with every row it had, and brought back. Run with `npm run test:postgres`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { TABLES, createDatabase, query, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { adminWorld } from './admin-helpers.js';
import { SETTINGS, SHOP, outAndBack, reply } from './admin-tenant.js';

await withPostgres('PostgreSQL: a tenant leaves and comes back', async () => {
  test('export, wipe, import on PostgreSQL: no row of the tenant is left in between, and it is the same afterwards', { timeout: 5 * 60_000 }, async (t) => {
    const database = await createDatabase('admin_tenant', { pgvector: true, rowLevelSecurity: true });
    let stop = async (): Promise<void> => undefined;
    t.after(async () => {
      await stop();
      await database.drop();
    });
    let ahead = 0;
    const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
    const world = await adminWorld(t, {
      settings: SETTINGS,
      config: { store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, trust: { signingKeyRef: 'env:SIGNING_KEY' } },
      server: { clock: { now: () => Date.now() + ahead }, transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value', DATABASE_URL: database.service, SIGNING_KEY: signingKey } },
    });
    stop = async () => void (await world.server.stop());
    // As the superuser: row-level security holds for everyone else, who would see nothing either way.
    const rows = async (): Promise<Record<string, number>> => {
      const counted: Record<string, number> = {};
      for (const table of TABLES) counted[table] = Number((await query<{ n: string }>(database.admin, [`SELECT count(*) AS n FROM ameen.${table} WHERE tenant_id = $1`, [SHOP]]))[0]?.n);
      return counted;
    };
    assert.ok(Object.values(await rows()).some((n) => n > 0));
    await outAndBack(world, (ms) => void (ahead += ms), async () => {
      assert.deepEqual(Object.entries(await rows()).filter(([, n]) => n > 0), []);
    });
  });
});
