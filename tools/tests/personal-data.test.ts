/** What the platform keeps about a customer, asked for and erased on a running server: in memory and on SQLite. On PostgreSQL: postgres-personal-data.test.ts. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { tenantScope, type HoldingKind } from '@ameen/kernel';
import { QUEUES, adminWorld } from './admin-helpers.js';
import { SETTINGS, SHOP, furnish, reply } from './admin-tenant.js';
import { WRITES, personalDataTests } from './personal-data-kit.js';
import { ROOT } from './server-helpers.js';

personalDataTests('memory', async () => ({ config: {} }), /./, 'every turn');

const directory = mkdtempSync(join(tmpdir(), 'ameen-personal-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
let opened = 0;
personalDataTests('sqlite', async () => ({ config: { store: { kind: 'sqlite', path: join(directory, `store-${(opened += 1)}.db`) } } }), WRITES, 'the yes');

test('every group of things the store holds of a tenant is on the list of decision 0113, so that no new place is forgotten', { timeout: 5 * 60_000 }, async (t) => {
  const world = await adminWorld(t, { settings: SETTINGS, server: { transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' } } });
  await furnish(world);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });
  const token = world.token(SHOP, 'cust-1');
  const session = await world.session(SHOP, token);
  for (const text of ['where is my order DS-20417?', 'Do you wrap gifts?', 'close my account', 'I want to speak to a person']) await world.say(SHOP, session, text, { token });
  const listed = [...readFileSync(join(ROOT, 'docs/decisions/0113-where-personal-data-is.md'), 'utf8').matchAll(/`([a-z_-]+(?:[.][a-z_-]+)*)(?:[.][*])?`/g)].map(([, name]) => String(name));
  const { holdings } = world.server.modules.store.storage;
  const held: string[] = [];
  for (const kind of ['kv', 'documents', 'events', 'jobs', 'vectors'] satisfies HoldingKind[]) held.push(...(await holdings.list(tenantScope(SHOP), kind, { limit: 1000 })).items);
  assert.ok(held.length > 30, String(held.length));
  assert.ok(held.some((name) => name.startsWith('runtime.case.')), 'a case is among them');
  assert.deepEqual(held.filter((name) => !listed.some((known) => name === known || (known.includes('.') && name.startsWith(`${known}.`)))), []);
});
