/** The count, the plans and the invoices on PostgreSQL. usage-on-store.ts says what is asked of them. Run with `npm run test:postgres`. */
import { after } from 'node:test';
import { clear, createDatabase, storeOpener, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { usageOnStore } from './usage-on-store.js';

await withPostgres('the count of what tenants use, and their invoices', async () => {
  const database = await createDatabase('usage', { pgvector: true, rowLevelSecurity: true });
  const stores = storeOpener();
  after(async () => {
    await stores.closeAll();
    await database.drop();
  });
  // Every write is tried on SQLite and in memory. Here each third one, which are others for the two ways to fail.
  usageOnStore('PostgreSQL', async (sealing) => {
    await stores.closeAll();
    await clear(database);
    return [stores.open({ url: database.service, sealing }), stores.open({ url: database.service, sealing })];
  }, 3);
});
