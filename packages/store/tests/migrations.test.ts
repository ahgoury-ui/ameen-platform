import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { applyMigrations, loadMigrations, parseMigration, type Migration, type MigrationTarget } from '../src/sql/migrations.js';

const EXPAND = '-- phase: expand\n';
const invalid = (pattern: RegExp) => (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.VALIDATION_FAILED && pattern.test(error.message);

interface FakeDatabase extends MigrationTarget {
  rows: { version: string; checksum: string }[];
  readonly ran: string[];
}

/** Undoes what a failed transaction did, as a database would. SQL with the word FAIL fails. */
function fakeDatabase(): FakeDatabase {
  const execute = async (sql: string): Promise<void> => {
    if (sql.includes('FAIL')) throw new Error('failed');
    database.ran.push(sql);
  };
  const database: FakeDatabase = {
    rows: [],
    ran: [],
    async transaction(work) {
      const before = [...database.rows];
      try {
        return await work({ applied: async () => database.rows, execute, record: async ({ version, checksum }: Migration) => void database.rows.push({ version, checksum }) });
      } catch (error) {
        database.rows = before;
        throw error;
      }
    },
    online: ({ sql }) => execute(sql),
  };
  return database;
}

test('both databases ship migrations with the same versions, and every one follows the rule', () => {
  const versions = (dialect: 'sqlite' | 'postgres'): string[] => loadMigrations(dialect).map((migration) => migration.version);
  assert.ok(versions('postgres').length > 0);
  assert.deepEqual(versions('sqlite'), versions('postgres'));
});

test('a file with a wrong name or without its phase is refused', () => {
  assert.throws(() => parseMigration('2_x.sql', EXPAND, 'sqlite'), invalid(/named/));
  assert.throws(() => parseMigration('0002_x.sql', 'CREATE TABLE x (a int);', 'sqlite'), invalid(/first line/));
});

test('migrations apply once in order; an edited or late one is refused, a newer unknown one is accepted', async () => {
  const one = parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (x int);`, 'sqlite');
  const two = parseMigration('0002_b.sql', `${EXPAND}CREATE TABLE b (x int);`, 'sqlite');
  const three = parseMigration('0003_c.sql', `${EXPAND}CREATE TABLE c (x int);`, 'sqlite');
  const database = fakeDatabase();
  assert.deepEqual(await applyMigrations(database, [one]), ['0001_a']);
  assert.deepEqual(await applyMigrations(database, [one, three]), ['0003_c']);
  assert.deepEqual(await applyMigrations(database, [one, three]), []);
  assert.deepEqual(database.ran, [...one.statements, ...three.statements]);
  assert.deepEqual(await applyMigrations(database, [one]), [], 'a node of the previous release meets a newer database');
  await assert.rejects(applyMigrations(database, [one, two, three]), invalid(/only go forward/));
  await assert.rejects(applyMigrations(database, [parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (x bigint);`, 'sqlite'), three]), invalid(/changed after/));
});

test('each migration is applied on its own: when one fails, those before it stay, and the next run goes on from there', async () => {
  const [one, broken, fixed, three] = ['CREATE TABLE a (x int);', 'CREATE TABLE "FAIL" (x int);', 'CREATE TABLE b (x int);', 'CREATE TABLE c (x int);']
    .map((sql, index) => parseMigration(`000${[1, 2, 2, 3][index]}_x.sql`, EXPAND + sql, 'sqlite')) as [Migration, Migration, Migration, Migration];
  const database = fakeDatabase();
  await assert.rejects(applyMigrations(database, [one, broken, three]), /failed/);
  assert.deepEqual(database.rows.map((row) => row.version), ['0001_x']);
  assert.deepEqual(await applyMigrations(database, [one, fixed, three]), ['0002_x', '0003_x']);
});

test('beside a release that serves nothing is removed: with a contract among what is pending, not even what comes before it is applied', async () => {
  const [one, two, three] = [['0001_a', EXPAND], ['0002_b', EXPAND], ['0003_c', '-- phase: contract\n']]
    .map(([version, phase]) => parseMigration(`${version}.sql`, phase === EXPAND ? `${phase}CREATE TABLE ${version?.slice(5)} (x int);` : `${phase}DROP TABLE a;`, 'sqlite')) as [Migration, Migration, Migration];
  const database = fakeDatabase();
  assert.deepEqual(await applyMigrations(database, [one], { expandOnly: true }), ['0001_a']);
  await assert.rejects(applyMigrations(database, [one, two, three], { expandOnly: true }), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.CONFLICT && /^0003_c would remove .* nothing was applied$/.test(error.message));
  assert.deepEqual(database.rows.map(({ version }) => version), ['0001_a']);
  assert.deepEqual(await applyMigrations(database, [one, two, three]), ['0002_b', '0003_c']);
  assert.deepEqual(await applyMigrations(database, [one, two, three], { expandOnly: true }), [], 'one that was applied before is no matter any more');
});

test('a migration outside a transaction is recorded only after it finished', async () => {
  const online = (table: string): Migration => parseMigration('0001_x.sql', `${EXPAND}-- transaction: none\nCREATE INDEX CONCURRENTLY i ON ${table} (x);`, 'postgres');
  const database = fakeDatabase();
  await assert.rejects(applyMigrations(database, [online('"FAIL"')]), /failed/);
  assert.deepEqual(database.rows, []);
  assert.deepEqual(await applyMigrations(database, [online('kv')]), ['0001_x']);
  assert.deepEqual(await applyMigrations(database, [online('kv')]), []);
});

test('a failure names the migration and the statement, inside; what users are told does not change', async () => {
  const named = (migration: string, statement: number) => (error: unknown): boolean => {
    assert.ok(error instanceof PlatformError);
    assert.ok(error.message.startsWith(`migration ${migration}, statement ${statement}: `), error.message);
    assert.deepEqual([error.code, error.details, (error.cause as Error).message], [ErrorCodes.INTERNAL, { migration, statement }, 'failed']);
    assert.doesNotMatch(error.publicMessage, /migration|statement|failed/);
    return true;
  };
  const broken = parseMigration('0002_b.sql', `${EXPAND}CREATE TABLE a (x int); CREATE TABLE b (y int); CREATE TABLE "FAIL" (x int); CREATE TABLE c (x int);`, 'sqlite');
  await assert.rejects(applyMigrations(fakeDatabase(), [broken]), named('0002_b', 3));
  const online = parseMigration('0003_i.sql', `${EXPAND}-- transaction: none\nCREATE INDEX CONCURRENTLY i ON "FAIL" (x);`, 'postgres');
  await assert.rejects(applyMigrations(fakeDatabase(), [online]), named('0003_i', 1));
});

test('the checksum does not depend on line ends', () => {
  const unix = parseMigration('0001_a.sql', `${EXPAND}CREATE TABLE a (\n  x int\n);`, 'sqlite');
  assert.deepEqual(parseMigration('0001_a.sql', unix.sql.replaceAll('\n', '\r\n'), 'sqlite'), unix);
});

test('beside a release that serves an accepted statement counts as what it is, whatever its file says of the phase', async () => {
  const accepted = (statement: string): Migration => parseMigration('0002_x.sql', `${EXPAND}-- accept: a reason that is long enough\n${statement};`, 'postgres');
  await assert.rejects(applyMigrations(fakeDatabase(), [accepted('DROP TABLE kv')], { expandOnly: true }), /0002_x would remove/);
  assert.deepEqual(await applyMigrations(fakeDatabase(), [accepted('DROP TABLE kv')]), ['0002_x']);
  assert.deepEqual(await applyMigrations(fakeDatabase(), [accepted('GRANT SELECT ON kv TO ameen_app')], { expandOnly: true }), ['0002_x']);
});
