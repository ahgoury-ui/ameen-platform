import { after } from 'node:test';
import { registerConformance } from './helpers.js';
import { createDatabase, postgresTarget, withPostgres } from './postgres-admin.js';

await withPostgres('conformance with row-level security and pgvector', async () => {
  const database = await createDatabase('full', { pgvector: true, rowLevelSecurity: true });
  after(database.drop);
  registerConformance('postgres, row-level security on, pgvector', postgresTarget(database));
});
