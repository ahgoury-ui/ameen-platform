/** Sealing on PostgreSQL: the conformance suite once more, and the cases of sealing itself, with a backup put back into another database. */
import { after } from 'node:test';
import { createLocalKeyService, memoryKeyVault } from '@ameen/kernel';
import { PostgresStore } from '../src/index.js';
import { carry } from './copy-kit.js';
import { registerConformance } from './helpers.js';
import { backupUrl, createDatabase, postgresTarget, query, withPostgres, type TestDatabase } from './postgres-admin.js';
import { dump, sealedCases, type World } from './sealed-kit.js';

await withPostgres('sealed', async () => {
  let keys = createLocalKeyService(memoryKeyVault());
  const whole = await createDatabase('sealed_conformance', { pgvector: true, rowLevelSecurity: true });
  after(whole.drop);
  const target = postgresTarget(whole);
  registerConformance('postgres, sealed', {
    persistent: target.persistent,
    reset: async () => (keys = createLocalKeyService(memoryKeyVault()), target.reset()),
    open: (options) => target.open({ ...options, sealing: { keys, plan: { indexed: () => 'all' } } }),
  });

  let count = 0;
  sealedCases('postgres', async (): Promise<World> => {
    const made: TestDatabase[] = [await createDatabase(`sealed_${(count += 1)}`, { pgvector: false, rowLevelSecurity: true })];
    let database = made[0] as TestDatabase;
    return {
      open: async (options = {}) => new PostgresStore({ ...options, url: database.service, poolSize: 3, pollMs: 20 }),
      rows: () => dump({ kind: 'postgres', url: backupUrl(database) }),
      backup: async () => {
        const into = await createDatabase(`sealed_${count}_copy`, { pgvector: false, rowLevelSecurity: true, migrated: false });
        made.push(into);
        await (await carry({ kind: 'postgres', url: backupUrl(database) }, { kind: 'postgres', url: into.owner })).publish();
        return { restore: async () => void (database = into) };
      },
      breakErasure: async () => void (await query(database.admin,
        `CREATE FUNCTION ameen.stop_erasure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'this test stops the erasure here'; END $$`,
        `CREATE TRIGGER stop_erasure BEFORE DELETE ON ameen.kv FOR EACH ROW WHEN (OLD.namespace <> 'store.keys') EXECUTE FUNCTION ameen.stop_erasure()`)),
      end: async () => {
        for (const one of made) await one.drop();
      },
    };
  });
});
