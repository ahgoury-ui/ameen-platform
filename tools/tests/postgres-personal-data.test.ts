/** What the platform keeps about a customer, asked for and erased, on PostgreSQL with row-level security. Run with `npm run test:postgres`. */
import { cryptoRegistry } from '@ameen/kernel';
import { after } from 'node:test';
import { createDatabase, withPostgres, type TestDatabase } from '../../packages/store/tests/postgres-admin.js';
import { WRITES, personalDataTests } from './personal-data-kit.js';

await withPostgres('PostgreSQL: what is kept about a customer', async () => {
  const databases: TestDatabase[] = [];
  after(async () => {
    for (const database of databases) await database.drop();
  });
  personalDataTests('PostgreSQL', async () => {
    const database = await createDatabase(`personal_data_${databases.length}`, { pgvector: true, rowLevelSecurity: true });
    databases.push(database);
    const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'personal' }).privateKey)]);
    return { config: { store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, trust: { signingKeyRef: 'env:SIGNING_KEY' } }, environment: { DATABASE_URL: database.service, SIGNING_KEY: signingKey } };
  }, WRITES, 'every turn');
});
