/** A request for a person through servers that are killed, on PostgreSQL. case-restart-kit.ts says how. Run with `npm run test:postgres`. */
import { test } from 'node:test';
import { createDatabase, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { throughKills } from './case-restart-kit.js';

await withPostgres('a request for a person through servers that are killed, on PostgreSQL', async () => {
  test('on PostgreSQL a request for a person goes through servers that are killed: nothing said is lost or there twice, and it waits again when the person does not come back', { timeout: 15 * 60_000 }, async (t) => {
    const database = await createDatabase('case_restart', { pgvector: true, rowLevelSecurity: true });
    await throughKills(t, { config: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, variables: { STORE: 'postgres', STORE_URL_REF: 'env:DATABASE_URL', DATABASE_URL: database.service }, remove: () => database.drop() });
  });
});
