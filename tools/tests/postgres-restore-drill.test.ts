/** The restore drill on PostgreSQL, each program with a role of its own. Run with `npm run test:postgres`. */
import { test } from 'node:test';
import { backupUrl, createDatabase, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { drill } from './restore-drill.js';

await withPostgres('restore drill', async () => {
  test('restore drill on PostgreSQL: copied while customers are served, destroyed, restored, verified, and two tenants have what was theirs', { timeout: 10 * 60_000 }, async (t) => {
    const options = { pgvector: true, rowLevelSecurity: true };
    const database = await createDatabase('drill', options);
    const postgres = { STORE: 'postgres', STORE_URL_REF: 'env:DATABASE_URL' };
    await drill(t, {
      store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' },
      server: { DATABASE_URL: database.service },
      backup: { ...postgres, DATABASE_URL: backupUrl(database) },
      restore: { ...postgres, DATABASE_URL: database.service, OWNER_URL_REF: 'env:OWNER_URL', OWNER_URL: database.owner },
      // The whole database, and a new one with the same name and nothing in it.
      destroy: async () => void (await createDatabase('drill', { ...options, migrated: false })),
      remove: () => database.drop(),
    });
  });
});
