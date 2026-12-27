/** The knowledge module on PostgreSQL: the tests of packages/server/tests over again, with row-level security and with the store's own filters alone. Run with `npm run test:postgres`. */
import { after } from 'node:test';
import { STORES } from '../../packages/server/tests/knowledge-stores.js';
import { clear, createDatabase, storeOpener, withPostgres, type TestDatabase } from '../../packages/store/tests/postgres-admin.js';

await withPostgres('PostgreSQL: the knowledge of a tenant', async () => {
  const opener = storeOpener();
  STORES.clear();
  const databases: TestDatabase[] = [];
  for (const [name, options] of [['with row-level security', { pgvector: true, rowLevelSecurity: true }], ['its own filters alone', { pgvector: false, rowLevelSecurity: false }]] as const) {
    const database = await createDatabase(`knowledge_${databases.length}`, options);
    databases.push(database);
    const store = opener.open({ url: database.service });
    STORES.set(`PostgreSQL, ${name}`, async () => (await clear(database), { store, done: async () => undefined }));
  }
  after(async () => {
    await opener.closeAll();
    for (const database of databases) await database.drop();
  });
  for (const file of ['search', 'life', 'races', 'scans']) await import(`../../packages/server/tests/knowledge-${file}.test.js`);
});
