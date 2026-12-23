import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { applyMigrations, loadMigrations, parseMigration, type Migration, type MigrationTx } from '../src/sql/migrations.js';

const EXPAND = '-- phase: expand\n';
const invalid = (pattern: RegExp) => (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.VALIDATION_FAILED && pattern.test(error.message);

function fakeDatabase(): MigrationTx & { readonly rows: { version: string; checksum: string }[]; readonly ran: string[] } {
  const rows: { version: string; checksum: string }[] = [];
  const ran: string[] = [];
  return {
    rows, ran,
    applied: async () => rows,
    execute: async (sql) => void ran.push(sql),
    record: async ({ version, checksum }: Migration) => void rows.push({ version, checksum }),
  };
}

test('both databases ship migrations with the same versions, and every one follows the rule', () => {
  const versions = (dialect: 'sqlite' | 'postgres'): string[] => loadMigrations(dialect).map((migration) => migration.version);
  assert.ok(versions('postgres').length > 0);
  assert.deepEqual(versions('sqlite'), versions('postgres'));
});

test('a migration that breaks the running release must be marked contract', () => {
  for (const statement of [
    'DROP TABLE kv', 'ALTER TABLE kv RENAME COLUMN a TO b', 'alter table kv\n  drop column a', 'TRUNCATE kv', 'DELETE FROM kv', 'ALTER TABLE kv ALTER COLUMN a TYPE bigint',
    'ALTER TABLE kv ALTER a SET DATA TYPE bigint', 'ALTER TABLE kv ALTER COLUMN a SET NOT NULL', 'REVOKE SELECT ON kv FROM ameen_app',
  ]) {
    assert.throws(() => parseMigration('0002_x.sql', `${EXPAND}${statement};`), invalid(/contract/), statement);
    assert.equal(parseMigration('0002_x.sql', `-- phase: contract\n${statement};`).phase, 'contract');
  }
  parseMigration('0002_x.sql', `${EXPAND}-- DROP nothing\nCREATE TABLE x (type text, note text DEFAULT 'DROP it');`);
});

test('a file with a wrong name or without its phase is refused', () => {
  assert.throws(() => parseMigration('2_x.sql', EXPAND), invalid(/named/));
  assert.throws(() => parseMigration('0002_x.sql', 'CREATE TABLE x (a int);'), invalid(/first line/));
});

test('migrations apply once in order; an edited or late one is refused, a newer unknown one is accepted', async () => {
  const one = parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (x int);`);
  const two = parseMigration('0002_b.sql', `${EXPAND}CREATE TABLE b (x int);`);
  const three = parseMigration('0003_c.sql', `${EXPAND}CREATE TABLE c (x int);`);
  const database = fakeDatabase();
  assert.deepEqual(await applyMigrations(database, [one]), ['0001_a']);
  assert.deepEqual(await applyMigrations(database, [one, three]), ['0003_c']);
  assert.deepEqual(await applyMigrations(database, [one, three]), []);
  assert.deepEqual(database.ran, [one.sql, three.sql]);
  assert.deepEqual(await applyMigrations(database, [one]), [], 'a node of the previous release meets a newer database');
  await assert.rejects(applyMigrations(database, [one, two, three]), invalid(/only go forward/));
  await assert.rejects(applyMigrations(database, [parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (x bigint);`), three]), invalid(/changed after/));
});

test('the checksum does not depend on line ends', () => {
  const unix = parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (\n  x int\n);`);
  assert.deepEqual(parseMigration('0001_a.sql', unix.sql.replaceAll('\n', '\r\n')), unix);
});
