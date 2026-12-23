import { after } from 'node:test';
import { registerConformance } from './helpers.js';
import { createDatabase, postgresTarget, withPostgres } from './postgres-admin.js';

// Each barrier alone must hold: here the explicit tenant filters, without row-level security.
// The database has no pgvector extension, so this run also covers the brute-force search.
await withPostgres('conformance with row-level security off and no pgvector', async () => {
  const database = await createDatabase('filters', { pgvector: false, rowLevelSecurity: false });
  after(database.drop);
  registerConformance('postgres, row-level security OFF, no pgvector', postgresTarget(database));
});
