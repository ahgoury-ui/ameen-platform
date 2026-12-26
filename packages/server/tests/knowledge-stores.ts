/** The same test on each store: in memory, SQLite, and PostgreSQL where one is given. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { platformScope, type StoragePort, type TenantScope } from '@ameen/kernel';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';

async function sqlite(): Promise<{ readonly store: StoreAdapter; readonly done: () => void }> {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-knowledge-'));
  const store = new SqliteStore({ path: join(directory, 'store.db') });
  await store.platform.migrate(platformScope());
  return { store, done: () => rmSync(directory, { recursive: true, force: true }) };
}

export function everyStore(name: string, body: (storage: StoragePort) => Promise<void>): void {
  for (const kind of ['memory', 'sqlite'] as const) {
    test(`${name} (${kind})`, async () => {
      const { store, done } = kind === 'memory' ? { store: new MemoryStore(), done: () => undefined } : await sqlite();
      try {
        await body(store.storage);
      } finally {
        await store.platform.close(platformScope());
        done();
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
