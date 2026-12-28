/** Copies of a SQLite database: exact, of one moment, into an empty place only. PostgreSQL is in postgres-copy.test.ts. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { ErrorCodes, systemClock } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { SqliteStore, openCopySource, openCopyTarget, type CopyPlace } from '../src/index.js';
import { UNFINISHED, loadMigrations, pendingMigrations } from '../src/sql/migrations.js';
import { SqliteDatabase } from '../src/sqlite/database.js';
import { BYTES, HELD_AT_MOST, a, b, carry, fill, fillWide, largestPortion, root } from './copy-kit.js';
import { temporaryDirectory } from './helpers.js';

const directory = temporaryDirectory();
const at = (name: string): Extract<CopyPlace, { kind: 'sqlite' }> => ({ kind: 'sqlite', path: join(directory.path, name) });

function everything(path: string): Record<string, unknown[]> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(({ name }) => String(name));
    return Object.fromEntries(names.map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all().map((row) => (name === 'schema_migrations' ? { ...row, applied_at: 0 } : { ...row }))]));
  } finally {
    db.close();
  }
}

const from = at('from.db');
const store = new SqliteStore({ path: from.path, durable: false });
await store.platform.migrate(root);
await fill(store);
after(async () => {
  await store.platform.close(root);
  directory.remove();
});

test('sqlite: every row of every table comes back as it was, from a database that is open, and the new file is its owner\'s alone', async () => {
  const into = at('exact.db');
  const target = await carry(from, into);
  assert.equal(existsSync(into.path), false, 'nobody finds it before it is published');
  await target.publish();
  assert.deepEqual(readdirSync(directory.path).filter((name) => name.startsWith('exact')), ['exact.db']);
  if (process.platform !== 'win32') assert.equal(statSync(into.path).mode & 0o777, 0o600);
  const [before, now] = [everything(from.path), everything(into.path)];
  assert.deepEqual(now, before);
  for (const [table, rows] of Object.entries(before)) if (table !== 'erasures') assert.ok(rows.length > 0, `${table} is empty: this test shows nothing for it`);
  const restored = new SqliteStore({ path: into.path });
  await restored.platform.ready(root);
  assert.deepEqual(Buffer.from((await restored.storage.blobs.get(a, 'file'))?.bytes ?? []), Buffer.from(BYTES));
  assert.equal((await restored.storage.blobs.get(b, 'empty'))?.bytes.byteLength, 0);
  await restored.platform.close(root);
});

test('sqlite: a copy shows one moment, whatever is written while it is read', async () => {
  const source = await openCopySource(from);
  const table = source.shape.tables.find(({ name }) => name === 'events');
  assert.ok(table);
  await store.storage.events.append(a, 'ledger', [{ type: 'later', data: {} }]);
  await store.storage.kv.set(a, 'names', 'later', 1);
  let later = 0;
  for (const one of source.shape.tables) for await (const rows of source.rows(one)) later += rows.filter((row) => row.includes('later')).length;
  await source.close();
  assert.equal(later, 0);
  assert.equal((await store.storage.kv.get(a, 'names', 'later'))?.value, 1, 'and nobody who writes had to wait');
});

test('sqlite: a portion is bounded by its bytes and not only by its rows, in every table with large values', async () => {
  const wide = at('wide.db');
  const large = new SqliteStore({ path: wide.path, durable: false });
  await large.platform.migrate(root);
  await fillWide(large);
  await large.platform.close(root);
  for (const table of ['blobs', 'documents', 'kv', 'events']) {
    const { most, rows } = await largestPortion(wide, table);
    assert.equal(rows, 24, table);
    assert.ok(most <= HELD_AT_MOST, `${table}: ${most} at once`);
  }
});

test('sqlite: a place that is not empty is refused and keeps what it has', async () => {
  const { shape, close } = await openCopySource(from);
  await close();
  for (const [name, beside] of [['taken.db', 'taken.db'], ['log.db', 'log.db-wal']] as const) {
    writeFileSync(join(directory.path, beside), 'somebody\'s');
    await refused(openCopyTarget(at(name), shape), ErrorCodes.CONFLICT);
    assert.equal(statSync(join(directory.path, beside)).size, 10);
  }
  // One that came to be while the copy was loaded, too.
  const target = await carry(from, at('late.db'));
  writeFileSync(at('late.db').path, 'somebody\'s');
  await refused(target.publish(), ErrorCodes.CONFLICT);
  await target.discard();
  assert.equal(statSync(at('late.db').path).size, 10);
  // Two at once: the second does not touch what the first is making.
  const first = await carry(from, at('two.db'));
  await refused(openCopyTarget(at('two.db'), shape), ErrorCodes.CONFLICT);
  await first.publish();
  assert.deepEqual(readdirSync(directory.path).filter((name) => name.includes('restoring')), []);
});

test('sqlite: a copy of a newer schema, of a changed one, of other tables or of another database is refused, and nothing is left', async () => {
  const place = at('refused.db');
  const other = '0099_from_the_future';
  const cases = [
    [ErrorCodes.VALIDATION_FAILED, (shape) => ({ ...shape, migrations: [...shape.migrations, { version: other, checksum: 'x' }] })],
    [ErrorCodes.VALIDATION_FAILED, (shape) => ({ ...shape, migrations: [] })],
    [ErrorCodes.VALIDATION_FAILED, (shape) => ({ ...shape, migrations: shape.migrations.map((one) => ({ ...one, checksum: 'sha-256:changed' })) })],
    [ErrorCodes.INTEGRITY_FAILED, (shape) => ({ ...shape, tables: shape.tables.slice(1) })],
    [ErrorCodes.INTEGRITY_FAILED, (shape) => ({ ...shape, tables: shape.tables.map((table) => (table.name === 'kv' ? { ...table, columns: table.columns.slice(1) } : table)) })],
    [ErrorCodes.VALIDATION_FAILED, (shape) => ({ ...shape, database: 'postgres' })],
  ] satisfies [string, NonNullable<NonNullable<Parameters<typeof carry>[2]>['shape']>][];
  for (const [code, shape] of cases) {
    await refused(carry(from, place, { shape }), code as typeof ErrorCodes.CONFLICT);
    assert.deepEqual(readdirSync(directory.path).filter((name) => name.startsWith('refused')), []);
  }
});

test('sqlite: a copy of an older schema is loaded into that schema and brought up to date', async () => {
  const [first] = loadMigrations('sqlite');
  assert.ok(first);
  const old = at('old.db');
  const database = new SqliteDatabase({ path: old.path, clock: systemClock, pollMs: 1000, durable: false, room: { calls: 10, perTenant: 10 }, migrations: [first] });
  await database.migrate();
  await database.platform('write', (tx) => tx.run('INSERT INTO directory (kind, key, owner) VALUES ($1, $2, $3)', ['host', 'old.example', 'tenant-a']));
  await database.close(false);
  await (await carry(old, at('renewed.db'))).publish();
  const renewed = new SqliteStore({ path: at('renewed.db').path });
  await renewed.platform.ready(root);
  assert.equal(await renewed.platform.directory.resolve(root, 'host', 'old.example'), 'tenant-a');
  await renewed.platform.close(root);
});

test('sqlite: there must be a database to copy, and it must have a schema', async () => {
  await refused(openCopySource(at('nowhere.db')), ErrorCodes.NOT_FOUND);
  assert.equal(existsSync(at('nowhere.db').path), false, 'looking for it does not make it');
  new DatabaseSync(at('bare.db').path).close();
  await refused(openCopySource(at('bare.db')), ErrorCodes.UNAVAILABLE);
});

test('a database with the mark of a restore is served and migrated by nobody', () => {
  const known = loadMigrations('postgres');
  assert.throws(() => pendingMigrations(known, [...known, { version: UNFINISHED, checksum: '' }]), /not complete/);
});
