/** The same test on each store: in memory and SQLite, and on PostgreSQL from tools/tests/postgres-knowledge.test.ts, which puts its own stores here first. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { platformScope, type StoragePort, type TenantScope } from '@ameen/kernel';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';

interface Opened {
  readonly store: StoreAdapter;
  done(): Promise<void>;
}

async function sqlite(): Promise<Opened> {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-knowledge-'));
  const store = new SqliteStore({ path: join(directory, 'store.db') });
  await store.platform.migrate(platformScope());
  return { store, done: async () => (await store.platform.close(platformScope()), rmSync(directory, { recursive: true, force: true })) };
}

/** How each store is opened, empty, for one test. */
export const STORES = new Map<string, () => Promise<Opened>>([
  ['memory', async () => ((store) => ({ store, done: async () => store.platform.close(platformScope()) }))(new MemoryStore())],
  ['sqlite', sqlite],
]);

export function everyStore(name: string, body: (storage: StoragePort, platform: StoreAdapter['platform']) => Promise<void>): void {
  for (const [kind, open] of STORES) {
    test(`${name} (${kind})`, async () => {
      const { store, done } = await open();
      try {
        await body(store.storage, store.platform);
      } finally {
        await done();
      }
    });
  }
}

/** The audiences the vectors of a tenant are filed under. */
export async function audience(storage: StoragePort, scope: TenantScope, vector: readonly number[]): Promise<string[]> {
  const { items } = await storage.holdings.list(scope, 'vectors');
  const found = await Promise.all(items.map((collection) => storage.vectors.query(scope, collection, { vector, topK: 1000 })));
  return [...new Set(found.flat().map(({ metadata }) => String(metadata['audience'])))].sort();
}
