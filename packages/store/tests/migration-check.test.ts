import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { parseMigration, type MigrationPhase } from '../src/sql/migrations.js';
import { statementsOf, tokenize, type SqlDialect } from '../src/sql/tokens.js';

const REASON = '-- accept: the owner of this change explains it here';
const parse = (phase: MigrationPhase, sql: string, dialect: SqlDialect = 'postgres'): unknown => parseMigration('0002_x.sql', `-- phase: ${phase}\n${sql}`, dialect);

function refused(phase: MigrationPhase, sql: string, pattern = /-- accept|contract/, dialect: SqlDialect = 'postgres'): void {
  const matches = (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.VALIDATION_FAILED && pattern.test(error.message);
  assert.throws(() => parse(phase, sql, dialect), matches, `${phase}: ${sql}`);
}

/** Disturbs the running release, or is of an unknown kind: allowed in a contract migration, or with a reason. */
const LATER = [
  'DROP TABLE kv', 'ALTER TABLE kv RENAME COLUMN a TO b', 'alter table kv\n  drop column a', 'TRUNCATE kv', 'DELETE FROM kv', "UPDATE kv SET value = ''", 'REVOKE SELECT ON kv FROM ameen_app',
  'ALTER TABLE kv ALTER COLUMN a TYPE bigint', 'ALTER TABLE kv ALTER a SET DATA TYPE bigint', 'ALTER TABLE kv ALTER COLUMN "my col" TYPE integer', 'ALTER TABLE kv ALTER COLUMN a SET NOT NULL',
  'ALTER TABLE kv ALTER COLUMN a DROP DEFAULT', 'ALTER TABLE "kv" DROP COLUMN "DROP NOT NULL"', 'ALTER TABLE kv ADD COLUMN ok text, DROP COLUMN a',
  'ALTER TABLE kv ADD COLUMN x text NOT NULL', 'ALTER TABLE kv ADD COLUMN x text NOT NULL DEFAULT NULL', 'ALTER TABLE kv ADD COLUMN x bigint DEFAULT now()', 'ALTER TABLE kv ADD COLUMN x bigserial',
  'ALTER TABLE kv ADD COLUMN x text UNIQUE', 'ALTER TABLE kv ADD COLUMN x text CHECK (x > 0)', 'ALTER TABLE kv ADD COLUMN x text REFERENCES tenants (id)',
  'ALTER TABLE kv ADD CONSTRAINT positive CHECK (version > 0)', 'ALTER TABLE kv ADD CHECK (version > 0)', 'ALTER TABLE kv ADD PRIMARY KEY (key)',
  'CREATE UNIQUE INDEX one ON kv (key)', 'CREATE UNIQUE INDEX one ON ameen.kv (key)', 'CREATE INDEX slow ON kv (key)',
  'CREATE TABLE IF NOT EXISTS kv (key text); CREATE UNIQUE INDEX one ON kv (key)', 'CREATE TABLE x (id text REFERENCES tenants (id))', 'CREATE TABLE x AS SELECT 1', 'CREATE TABLE x (a int) INHERITS (kv)',
  "SELECT '--'; DROP TABLE kv; SELECT '--'", "SELECT 'it''s'; DROP TABLE kv; SELECT ''''", "SELECT E'\\''; DROP TABLE kv; --'", 'SELECT $a$ $b$ $a$; DROP TABLE kv; SELECT $a$ $a$', '/* /* */ */ DROP TABLE kv', 'SELECT "--"; DROP TABLE kv',
  'SELECT remove_everything()', 'SELECT 1 INTO copy', 'WITH gone AS (DELETE FROM kv RETURNING 1) SELECT 1', 'INSERT INTO kv SELECT * FROM kv', "INSERT INTO kv VALUES (remove_everything())", "INSERT INTO kv (key) VALUES ('a') ON CONFLICT (key) DO UPDATE SET key = ''",
  'CREATE TRIGGER t AFTER INSERT ON kv EXECUTE FUNCTION f()', 'CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE VIEW v AS SELECT 1', 'VACUUM kv', 'SET standard_conforming_strings = off', 'LOCK TABLE kv', 'ALTER INDEX i RENAME TO j',
  'ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO PUBLIC', 'ALTER TABLE kv ENABLE ROW LEVEL SECURITY', 'ALTER TABLE kv ATTACH PARTITION p DEFAULT',
];

/** Can weaken the separation of tenants, or cannot be followed: needs a reason in every phase. */
const NEVER_UNEXPLAINED = [
  "DO $$ BEGIN EXECUTE 'DROP TABLE kv'; END $$", "DO 'BEGIN END'", 'DO LANGUAGE plpgsql $x$ BEGIN END $x$', 'CALL p()', 'EXECUTE prepared',
  'ALTER TABLE kv DISABLE ROW LEVEL SECURITY', 'ALTER TABLE kv NO FORCE ROW LEVEL SECURITY', 'ALTER TABLE kv ADD COLUMN x text, NO /* */ FORCE\n ROW LEVEL SECURITY',
  'CREATE TABLE x (a int); ALTER TABLE x DISABLE ROW LEVEL SECURITY', 'DROP POLICY tenant_isolation ON kv', 'ALTER POLICY tenant_isolation ON kv USING (true)', 'CREATE POLICY p ON kv USING (true)', 'CREATE POLICY "p on x" ON "kv" USING (true)',
  'ALTER ROLE ameen_app BYPASSRLS', 'CREATE ROLE r', 'ALTER TABLE kv OWNER TO ameen_app', 'GRANT ameen_owner TO ameen_app', 'GRANT ALL ON kv TO ameen_app', 'GRANT TRUNCATE ON kv TO ameen_app', 'GRANT SELECT ON kv TO PUBLIC', 'SET ROLE x', 'SET LOCAL row_security = off',
  'CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$', 'COMMIT', 'ROLLBACK', 'CREATE INDEX CONCURRENTLY i ON kv (key)',
];

const FINE = [
  'CREATE TABLE x (type text, note text DEFAULT \'DROP it\', "DROP TABLE" int CHECK (type <> \'\'))', '-- DROP nothing\n/* TRUNCATE kv */ CREATE TABLE x (a int)', "SELECT 'DROP TABLE kv; --'", 'COMMENT ON TABLE kv IS $$DROP TABLE kv$$',
  'ALTER TABLE kv ALTER COLUMN payload DROP NOT NULL', 'ALTER TABLE kv ALTER COLUMN payload SET DEFAULT 1', 'ALTER TABLE kv ADD COLUMN rename text', 'ALTER TABLE kv ADD rename text NULL, ADD COLUMN "drop" bigint DEFAULT 0 NOT NULL',
  "ALTER TABLE kv ADD COLUMN IF NOT EXISTS x text COLLATE \"C\" NOT NULL DEFAULT 'a'", "ALTER TABLE kv ADD COLUMN x jsonb NOT NULL DEFAULT '{}'::jsonb", 'ALTER TABLE kv ADD COLUMN x numeric(10, 2) DEFAULT -1', 'ALTER TABLE kv ADD COLUMN x real[]',
  'CREATE TABLE x (a int); CREATE UNIQUE INDEX i ON x (a); CREATE INDEX j ON ameen.x (a); ALTER TABLE x ENABLE ROW LEVEL SECURITY; ALTER TABLE x FORCE ROW LEVEL SECURITY; CREATE POLICY p ON x USING (true); GRANT SELECT, INSERT ON x TO ameen_app',
  'CREATE TABLE x (id text PRIMARY KEY); CREATE TABLE y (x text REFERENCES x (id), y text REFERENCES y (y))', "INSERT INTO kv (key) VALUES ('a'), ('b') ON CONFLICT (key) DO NOTHING", 'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', ';;',
];

test('an expand migration refuses what disturbs the running release and whatever it does not know, unless a reason stands above it', () => {
  for (const sql of LATER) {
    refused('expand', `${sql};`);
    parse('contract', `${sql};`);
  }
  for (const sql of LATER.filter((text) => !text.includes(';'))) parse('expand', `${REASON}\n${sql};`);
});

test('no phase allows code that cannot be followed, or a weaker separation of tenants, without a reason', () => {
  for (const sql of NEVER_UNEXPLAINED) for (const phase of ['expand', 'contract'] as const) refused(phase, `${sql};`, /-- accept|transaction: none/);
  for (const sql of NEVER_UNEXPLAINED.filter((text) => !text.includes(';'))) parse('expand', `${REASON}\n${sql};`);
});

test('ordinary additions need no explanation', () => {
  for (const sql of FINE) parse('expand', `${sql};`);
});

test('the refusal says what is hidden in a block, also in the text of dynamic SQL', () => {
  refused('expand', "DO $$ BEGIN EXECUTE 'DROP TABLE kv'; END $$;", /it contains DROP\)/);
  refused('contract', "DO $$ BEGIN EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', 'kv'); END $$;", /DISABLE ROW LEVEL SECURITY/);
});

test('a reason covers the next statement only, must be one, and must stand on its own line', () => {
  parse('expand', `${REASON}\n-- and a further remark\nDROP TABLE a;`);
  refused('expand', `${REASON}\nDROP TABLE a;\nDROP TABLE b;`, /statement 2 DROP/);
  refused('expand', `SELECT 1; ${REASON}\nDROP TABLE a;`);
  refused('expand', '-- accept: ok\nDROP TABLE a;');
  refused('expand', `DROP TABLE a; ${REASON}`);
  refused('expand', `/* ${REASON} */ DROP TABLE a;`);
  refused('expand', `SELECT '\n${REASON}\n'; DROP TABLE a;`);
});

test('text that is never closed is refused', () => {
  for (const sql of ["SELECT 'a", 'SELECT "a', 'SELECT $x$ a $y$', '/* a', '/* /* */']) refused('contract', sql, /never closed|missing/);
});

test('sqlite reads its own quotes, and indexes on existing tables only lock a file that has one writer anyway', () => {
  parse('expand', 'CREATE TABLE [x;y] (`a;b` text) STRICT, WITHOUT ROWID; CREATE INDEX i ON kv (key); /* /* */ SELECT 1;', 'sqlite');
  refused('expand', 'SELECT [a\'b]; DROP TABLE kv; SELECT [\'];', /DROP/, 'sqlite');
  refused('expand', 'CREATE UNIQUE INDEX i ON kv (key);', /UNIQUE/, 'sqlite');
});

test('outside a transaction there may be one index, built or dropped so that it can be repeated', () => {
  const online = (sql: string, phase: MigrationPhase = 'expand'): unknown => (parse(phase, `-- transaction: none\n${sql}`) as { index?: unknown }).index;
  assert.deepEqual(online('CREATE INDEX CONCURRENTLY by_key ON kv (key);'), { name: 'by_key', action: 'create' });
  assert.deepEqual(online('CREATE UNIQUE INDEX CONCURRENTLY "By Key" ON kv (key);', 'contract'), { name: 'By Key', action: 'create' });
  assert.deepEqual(online('DROP INDEX CONCURRENTLY IF EXISTS ameen.by_key;', 'contract'), { name: 'by_key', action: 'drop' });
  refused('expand', '-- transaction: none\nDROP INDEX CONCURRENTLY IF EXISTS i;', /contract/);
  refused('expand', '-- transaction: none\nCREATE UNIQUE INDEX CONCURRENTLY i ON kv (key);', /UNIQUE/);
  for (const sql of ['CREATE TABLE x (a int);', 'CREATE INDEX i ON kv (key);', 'DROP INDEX CONCURRENTLY i;', '', 'CREATE INDEX CONCURRENTLY i ON kv (key); SELECT 1;']) refused('contract', `-- transaction: none\n${sql}`, /one CREATE INDEX CONCURRENTLY/);
  refused('expand', '-- transaction: none\nCREATE INDEX i ON kv (key);', /only for PostgreSQL/, 'sqlite');
});

test('the tokenizer tells code, text and comments apart', () => {
  const kinds = tokenize(`SELECT a.b, 'it''s', E'\\'', $$x;$$, "q""q", 1.5e3 -- end\n;`, 'postgres').map(({ kind, value }) => [kind, value]);
  assert.deepEqual(kinds, [
    ['word', 'SELECT'], ['word', 'a'], ['symbol', '.'], ['word', 'b'], ['symbol', ','], ['text', "it's"], ['symbol', ','], ['text', "'"], ['symbol', ','], ['text', 'x;'],
    ['symbol', ','], ['name', 'q"q'], ['symbol', ','], ['number', '1.5e3'], ['comment', '-- end'], ['symbol', ';'],
  ]);
  assert.equal(statementsOf(tokenize("SELECT ';'; ; SELECT 2", 'sqlite')).length, 2);
});
