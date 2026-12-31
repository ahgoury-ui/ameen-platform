import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { platformScope } from '@ameen/kernel';
import { SqliteStore } from '@ameen/store';
import { usageOnStore } from './usage-on-store.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-usage-'));
const stores: SqliteStore[] = [];
let made = 0;
const closeAll = async (): Promise<void> => void (await Promise.all(stores.splice(0).map((store) => store.platform.close(platformScope()))));
after(async () => {
  await closeAll();
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

usageOnStore('SQLite', async (sealing) => {
  await closeAll();
  const path = join(directory, `store-${(made += 1)}.db`);
  // The data is thrown away, so nothing is gained by waiting for the disk.
  for (let server = 0; server < 2; server += 1) stores.push(new SqliteStore({ path, durable: false, sealing }));
  await stores[0]?.platform.migrate(platformScope());
  return [...stores];
});
