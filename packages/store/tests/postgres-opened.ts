import { afterEach } from 'node:test';
import { platformScope, systemClock, tenantScope } from '@ameen/kernel';
import { PostgresStore, type PostgresStoreOptions } from '../src/index.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { connectionsGone, type TestDatabase } from './postgres-admin.js';

export const a = tenantScope('tenant-a');
export const b = tenantScope('tenant-b');
export const root = platformScope();
export const event = { type: 'e', data: {} };
export const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  if (process.env['TEST_POSTGRES_URL']) await connectionsGone();
});

export function openStore(options: PostgresStoreOptions): PostgresStore {
  const store = new PostgresStore({ poolSize: 4, onError: () => {}, ...options });
  open.push({ close: () => store.platform.close(root) });
  return store;
}

/** The adapter's own connection path, for statements the adapter would never send. */
export function openRaw(url: string): PostgresDatabase {
  const settings = { url, poolSize: 1, clock: systemClock, pollMs: 1000, statementTimeoutMs: 5000, room: { calls: 100, perTenant: 100 }, vectorSearch: undefined };
  const database = new PostgresDatabase(settings, () => {}, () => {});
  open.push({ close: () => database.close(false) });
  return database;
}

/** One row of tenant-a and one of tenant-b in every tenant table. */
export async function fillBoth(database: TestDatabase): Promise<void> {
  const { storage } = openStore({ url: database.service });
  for (const scope of [a, b]) {
    await storage.kv.set(scope, 'n', 'k', 1);
    await storage.documents.put(scope, 'c', 'd', {});
    await storage.events.append(scope, 's', [event]);
    await storage.jobs.enqueue(scope, { queue: 'q', payload: {} });
    await storage.vectors.upsert(scope, 'c', [{ id: 'v', vector: [1], metadata: {} }]);
    await storage.blobs.put(scope, 'b', new Uint8Array(1));
  }
}
