/** The restore drill on SQLite. On PostgreSQL: postgres-restore-drill.test.ts. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { drill } from './restore-drill.js';

test('restore drill on SQLite: copied while customers are served, destroyed, restored, verified, and two tenants have what was theirs', { timeout: 5 * 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-drill-store-'));
  const path = join(directory, 'store.db');
  const settings = { STORE: 'sqlite', STORE_PATH: path };
  await drill(t, {
    store: { kind: 'sqlite', path }, server: {}, backup: settings, restore: settings,
    destroy: async () => {
      for (const end of ['', '-wal', '-shm']) rmSync(path + end, { force: true, maxRetries: 5 });
    },
    remove: async () => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }),
  });
});
