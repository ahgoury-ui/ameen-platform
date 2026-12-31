/** A request for a person through servers that are killed, on SQLite. case-restart-kit.ts says how; postgres-case-restart.test.ts does the same on PostgreSQL. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { throughKills } from './case-restart-kit.js';

test('a request for a person goes through servers that are killed: nothing said is lost or there twice, and it waits again when the person does not come back', { timeout: 15 * 60_000 }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-case-'));
  const path = join(folder, 'store.db');
  await throughKills(t, { config: { kind: 'sqlite', path }, variables: { STORE: 'sqlite', STORE_PATH: path }, remove: () => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) });
});
