import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { parseMigration, type Migration, type MigrationPhase } from '../src/sql/migrations.js';
import { statementsOf, tokenize, type SqlDialect } from '../src/sql/tokens.js';

const REASON = '-- accept: the owner of this change explains it here';
const PHASES = ['expand', 'contract'] as const;
const parse = (phase: MigrationPhase, sql: string, dialect: SqlDialect = 'postgres'): Migration => parseMigration('0002_x.sql', `-- phase: ${phase}\n${sql}`, dialect);

function refused(phase: MigrationPhase, sql: string, pattern = /-- accept|contract/, dialect: SqlDialect = 'postgres'): void {
  const matches = (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.VALIDATION_FAILED && pattern.test(error.message);
  assert.throws(() => parse(phase, sql, dialect), matches, `${phase}: ${sql}`);
}

/** Disturbs the running release: allowed in a contract migration, or with a reason. */
const LATER = [
  'DROP TABLE kv', 'ALTER TABLE kv RENAME COLUMN a TO b', 'alter table kv\n  drop column a', 'TRUNCATE kv', 'DELETE FROM kv', "UPDATE kv SET value = ''", 'DROP INDEX kv_expiring', 'ALTER INDEX i RENAME TO j',
  'ALTER TABLE kv ALTER COLUMN a TYPE bigint', 'ALTER TABLE kv ALTER a SET DATA TYPE bigint', 'ALTER TABLE kv ALTER COLUMN "my col" TYPE integer', 'ALTER TABLE kv ALTER COLUMN a SET NOT NULL',
  'ALTER TABLE kv ALTER COLUMN a DROP DEFAULT', 'ALTER TABLE "kv" DROP COLUMN "DROP NOT NULL"', 'ALTER TABLE kv ADD COLUMN ok text, DROP COLUMN a', 'ALTER TABLE kv ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE kv ADD COLUMN x text NOT NULL', 'ALTER TABLE kv ADD COLUMN x text NOT NULL DEFAULT NULL', 'ALTER TABLE kv ADD COLUMN x bigint DEFAULT now()', 'ALTER TABLE kv ADD COLUMN x bigserial',
  'ALTER TABLE kv ADD COLUMN x text UNIQUE', 'ALTER TABLE kv ADD COLUMN x text CHECK (x > 0)', 'ALTER TABLE kv ADD COLUMN x text REFERENCES tenants (id)',
  'ALTER TABLE kv ADD CONSTRAINT positive CHECK (version > 0)', 'ALTER TABLE kv ADD CHECK (version > 0)', 'ALTER TABLE kv ADD PRIMARY KEY (key)',
  'CREATE UNIQUE INDEX one ON kv (key)', 'CREATE UNIQUE INDEX one ON ameen.kv (key)', 'CREATE INDEX slow ON kv (key)',
  'CREATE TABLE IF NOT EXISTS kv (key text); CREATE UNIQUE INDEX one ON kv (key)', 'CREATE TABLE x (id text REFERENCES tenants (id))', 'CREATE TABLE x (a int); ALTER TABLE x ADD FOREIGN KEY (a) REFERENCES kv (version)',
  "SELECT '--'; DROP TABLE kv; SELECT '--'", "SELECT 'it''s'; DROP TABLE kv; SELECT ''''", "SELECT E'\\''; DROP TABLE kv; --'", 'SELECT $a$ $b$ $a$; DROP TABLE kv; SELECT $a$ $a$', '/* /* */ */ DROP TABLE kv',
];

/** Can weaken the separation of tenants, runs code, or is of an unknown kind: needs a reason in every phase. */
const NEVER_UNEXPLAINED = [
  // Code that cannot be followed, or that runs later.
  "DO $$ BEGIN EXECUTE 'DROP TABLE kv'; END $$", "DO 'BEGIN END'", 'DO LANGUAGE plpgsql $x$ BEGIN END $x$', 'CALL p()', 'EXECUTE prepared', "PREPARE p AS SELECT 1", "PREPARE TRANSACTION 'x'",
  'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$',
  'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE ameen.kv DISABLE ROW LEVEL SECURITY; END $$; SELECT f()', 'CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END', 'ALTER FUNCTION f() SECURITY DEFINER', 'DROP FUNCTION f()',
  'CREATE PROCEDURE p() LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE TRIGGER t AFTER INSERT ON kv EXECUTE FUNCTION f()', 'CREATE OR REPLACE TRIGGER t AFTER INSERT ON kv EXECUTE FUNCTION f()', 'CREATE CONSTRAINT TRIGGER t AFTER INSERT ON kv FOR EACH ROW EXECUTE FUNCTION f()', 'DROP TRIGGER t ON kv',
  'CREATE RULE r AS ON INSERT TO kv DO INSTEAD NOTHING', 'CREATE EVENT TRIGGER t ON ddl_command_end EXECUTE FUNCTION f()', 'CREATE OPERATOR === (LEFTARG = text, RIGHTARG = text, FUNCTION = f)', 'CREATE CAST (text AS int) WITH FUNCTION f(text)',
  'CREATE AGGREGATE total (int) (SFUNC = f, STYPE = int)', 'CREATE EXTENSION vector', 'DROP EXTENSION vector', 'CREATE TRUSTED LANGUAGE l',
  // Who may do what, and see which rows.
  'ALTER TABLE kv DISABLE ROW LEVEL SECURITY', 'ALTER TABLE kv NO FORCE ROW LEVEL SECURITY', 'ALTER TABLE kv ADD COLUMN x text, NO /* */ FORCE\n ROW LEVEL SECURITY', 'CREATE TABLE x (a int); ALTER TABLE x DISABLE ROW LEVEL SECURITY',
  'DROP POLICY tenant_isolation ON kv', 'ALTER POLICY tenant_isolation ON kv USING (true)', 'CREATE POLICY p ON kv USING (true)', 'CREATE POLICY "p on x" ON "kv" USING (true)', 'CREATE TABLE x (a int); CREATE POLICY p ON x USING (true)',
  'ALTER ROLE ameen_app BYPASSRLS', 'CREATE ROLE r', 'ALTER USER u SUPERUSER', 'ALTER TABLE kv OWNER TO ameen_app', 'REASSIGN OWNED BY a TO b', 'SET ROLE x', 'SET LOCAL row_security = off', 'SET SESSION AUTHORIZATION x', 'RESET ROLE',
  'GRANT ameen_owner TO ameen_app', 'GRANT ALL ON kv TO ameen_app', 'GRANT SELECT ON kv TO PUBLIC', 'CREATE TABLE x (a int); GRANT SELECT ON x TO ameen_app', 'REVOKE SELECT ON kv FROM ameen_app',
  'ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC', 'ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO PUBLIC', 'ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
  // Calls of functions that are not known to be harmless, wherever they stand.
  'SELECT f()', 'SELECT remove_everything ()', 'SELECT "lower"(\'a\')', 'SELECT ameen.lower(\'a\')', "SELECT set_config('row_security', 'off', false)", "SELECT 1 + abs(f())", 'INSERT INTO kv VALUES (remove_everything())', "INSERT INTO kv (key) VALUES (f('a'))",
  'CREATE TABLE x (a int DEFAULT f())', 'CREATE TABLE x (a int DEFAULT f()); INSERT INTO x DEFAULT VALUES', 'CREATE TABLE x (a int CHECK (f(a) > 0))', 'CREATE TABLE x (a int GENERATED ALWAYS AS (f(1)) STORED)', 'CREATE TABLE x (a int); CREATE INDEX i ON x (f(a))',
  'CREATE TABLE x (a int); CREATE INDEX i ON x (a) WHERE f(a)', 'CREATE TABLE x (a int); CREATE INDEX i ON x ((x.f))', 'CREATE TABLE x (a int, CHECK ((x).f))', 'CREATE TABLE x (a int); ALTER TABLE x ADD CHECK (ameen.f(a))',
  'ALTER TABLE kv ALTER COLUMN version SET DEFAULT f()', 'ALTER TABLE kv ALTER COLUMN version SET DEFAULT ameen.f()', 'ALTER TABLE kv ADD COLUMN x int DEFAULT f()', 'ALTER TABLE kv ALTER COLUMN a TYPE int USING f(a)', 'DELETE FROM kv WHERE f(key)', 'UPDATE kv SET value = f(value)',
  // Words that are syntax or a type in one place, and the name of a function in another.
  'CREATE TABLE t (a int DEFAULT set(1))', 'CREATE TABLE t (a int DEFAULT varying(1))', 'CREATE TABLE t (a int DEFAULT timestamptz(1))', 'CREATE TABLE t (a int DEFAULT include(1))', 'CREATE TABLE t (a int DEFAULT key(1))', 'CREATE TABLE t (a int DEFAULT conflict(1))',
  'CREATE TABLE t (a int DEFAULT numeric(10, 2))', 'CREATE TABLE t (a int DEFAULT blob(1))', 'CREATE TABLE t (a int DEFAULT text(1))', 'CREATE TABLE t (a int DEFAULT is(1))', 'CREATE TABLE t (a int, CHECK (set(1) > 0))', 'CREATE TABLE t (a int, CHECK (a > 0 AND varying(1)))',
  'CREATE TABLE t (a int CHECK (coalesce(a, timestamptz(1)) > 0))', 'CREATE TABLE t (a set(b))', "CREATE TABLE t (a set('x'))", 'CREATE TABLE t (a int); CREATE INDEX i ON t (varying(1))', 'CREATE TABLE t (a int); CREATE INDEX i ON t (a) WHERE set(1)', 'CREATE TABLE t (a int DEFAULT character(varying(1)))',
  'SELECT set(1)', 'SELECT 1, varying(1)', 'SELECT varchar(1)', 'SELECT 1 AS x, date(1)', 'SELECT CAST(set(1) AS int)', 'INSERT INTO kv VALUES (set(1))', 'INSERT INTO kv VALUES (1, timestamptz(1))',
  'ALTER TABLE kv ALTER COLUMN a SET DEFAULT set(1)', 'ALTER TABLE kv ADD COLUMN a int DEFAULT varying(1)', 'ALTER TABLE kv ADD COLUMN a int DEFAULT timestamptz(3)', 'ALTER TABLE kv ALTER COLUMN a TYPE int USING varying(1)', 'ALTER TABLE kv ADD CHECK (set(1))',
  // Whatever the check does not know.
  'CREATE TABLE x AS SELECT 1', 'CREATE TABLE x (a int) INHERITS (kv)', 'SELECT "--"; DROP TABLE kv', 'SELECT 1 INTO copy', 'WITH gone AS (DELETE FROM kv RETURNING 1) SELECT 1', 'INSERT INTO kv SELECT * FROM kv', 'CREATE VIEW v AS SELECT 1',
  "INSERT INTO kv (key) VALUES ('a') ON CONFLICT (key) DO UPDATE SET key = ''", 'VACUUM kv', 'SET standard_conforming_strings = off', 'LOCK TABLE kv', 'ALTER TABLE kv ATTACH PARTITION p DEFAULT', 'ALTER TABLE kv DISABLE TRIGGER ALL', 'ALTER TABLE kv INHERIT x',
  'COMMIT', 'ROLLBACK', 'BEGIN', "COPY kv FROM PROGRAM 'x'", 'CREATE INDEX CONCURRENTLY i ON kv (key)',
];

const FINE = [
  'CREATE TABLE x (type text, note text DEFAULT \'DROP it\', "DROP TABLE" int CHECK (type <> \'\'))', '-- DROP nothing\n/* TRUNCATE kv */ CREATE TABLE x (a int)', "SELECT 'DROP TABLE kv; --'", 'COMMENT ON TABLE kv IS $$DROP TABLE kv$$',
  'ALTER TABLE kv ALTER COLUMN payload DROP NOT NULL', 'ALTER TABLE kv ALTER COLUMN payload SET DEFAULT 1', 'ALTER TABLE kv ADD COLUMN rename text', 'ALTER TABLE kv ADD rename text NULL, ADD COLUMN "drop" bigint DEFAULT 0 NOT NULL',
  "ALTER TABLE kv ADD COLUMN IF NOT EXISTS x text COLLATE \"C\" NOT NULL DEFAULT 'a'", "ALTER TABLE kv ADD COLUMN x jsonb NOT NULL DEFAULT '{}'::jsonb", 'ALTER TABLE kv ADD COLUMN x numeric(10, 2) DEFAULT -1', 'ALTER TABLE kv ADD COLUMN x real[]',
  'CREATE TABLE x (a int); CREATE UNIQUE INDEX i ON x (a); CREATE INDEX j ON ameen.x (a); ALTER TABLE x ENABLE ROW LEVEL SECURITY; ALTER TABLE x FORCE ROW LEVEL SECURITY; ALTER TABLE x ADD UNIQUE (a)',
  'CREATE TABLE x (id text PRIMARY KEY); CREATE TABLE y (x text REFERENCES x (id), y text REFERENCES y (y))', "INSERT INTO kv (key) VALUES ('a'), ('b') ON CONFLICT (key) DO NOTHING", ';;',
  "CREATE TABLE IF NOT EXISTS ameen.x (a varchar(10) COLLATE pg_catalog.\"C\" DEFAULT lower('A'), b timestamptz DEFAULT now(), c uuid DEFAULT pg_catalog.gen_random_uuid(), UNIQUE (a, b), CHECK (a IN ('b') AND (b IS NOT NULL OR length(a) > 1)))",
  "CREATE TABLE x (a int); CREATE INDEX i ON x USING btree (lower(coalesce(a, 'b'))) INCLUDE (a) WHERE (a > 1)", "INSERT INTO kv (key, value) VALUES (lower('A'), 1)",
  'CREATE TABLE x (a character varying(10), b char(3) NOT NULL, c timestamptz(3) DEFAULT now(), "d" numeric(10, 2) DEFAULT 1.5::numeric(10, 2), set varchar(5), e bit varying(8), f time(3), g vector(384), CHECK (CAST(b AS varchar(2)) > \'\'))',
  "ALTER TABLE kv ADD COLUMN IF NOT EXISTS x numeric(10, 2) DEFAULT 1", 'CREATE TABLE x (a int); ALTER TABLE x ALTER COLUMN a SET DEFAULT (1), ALTER COLUMN a TYPE varchar(10), ADD COLUMN b character varying(3), ADD PRIMARY KEY (a)',
];

test('an expand migration refuses what disturbs the running release, unless a reason stands above it', () => {
  for (const sql of LATER) {
    refused('expand', `${sql};`);
    parse('contract', `${sql};`);
  }
  for (const sql of LATER.filter((text) => !text.includes(';'))) parse('expand', `${REASON}\n${sql};`);
});

test('no phase allows code, a change of rights or something unknown without a reason', () => {
  for (const sql of NEVER_UNEXPLAINED) for (const phase of PHASES) refused(phase, `${sql};`, /-- accept|transaction: none/);
  for (const sql of NEVER_UNEXPLAINED.filter((text) => !text.includes(';'))) parse('expand', `${REASON}\n${sql};`);
});

test('ordinary additions need no explanation', () => {
  for (const sql of FINE) for (const phase of PHASES) parse(phase, `${sql};`);
});

test('the refusal says what is hidden in a block or function, also in the text of dynamic SQL', () => {
  refused('expand', "DO $$ BEGIN EXECUTE 'DROP TABLE kv'; END $$;", /it contains DROP\)/);
  refused('contract', "DO $$ BEGIN EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', 'kv'); END $$;", /DISABLE ROW LEVEL SECURITY/);
  refused('contract', 'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE ameen.kv DISABLE ROW LEVEL SECURITY; END $$;', /it contains .*DISABLE ROW LEVEL SECURITY/);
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

test('a comment ends where the database ends it', () => {
  refused('expand', 'CREATE TABLE cr_new (a int); -- tidy up later\rDROP TABLE cr_victim;', /DROP/);
  refused('contract', '-- nothing here\rSELECT f();', /function/);
  parse('expand', `CREATE TABLE a (x int);\r\n${REASON}\r\nDROP TABLE b;\r\n`);
  refused('contract', 'SELECT 1; -- harmless\rSELECT 2;', /U\+000D/, 'sqlite');
});

test('characters that hide or disguise what stands there are allowed in string literals only', () => {
  const characters = ['\u0000', '\u0008', '\u000b', '\u000c', '\u001b', '\u007f', '\u0085', '\u00a0', '\u00ad', '\u115f', '\u180e', '\u2003', '\u200b', '\u2028', '\u2029', '\u202e', '\u2066', '\u2800', '\u3000', '\u3164', '\ufeff', '\ufffd'];
  for (const dialect of ['postgres', 'sqlite'] as const) {
    for (const char of characters) {
      const code = new RegExp(`U\\+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} `);
      for (const sql of [`SELECT${char} 1;`, `SELECT 1; -- a${char}b`, `/* ${char} */ SELECT 1;`, `CREATE TABLE "a${char}" (x int);`, `CREATE TABLE a${char} (x int);`]) refused('contract', sql, code, dialect);
      parse('expand', `SELECT 'a${char}b';`, dialect);
    }
    parse('expand', "-- G\u00fcnl\u00fck, \u0633\u062c\u0644\n\tCREATE TABLE caf\u00e9 (\u0627\u0633\u0645 text);", dialect);
  }
});

test('text that a database would read on from one literal into the next is refused', () => {
  // In PostgreSQL the second is a part of the first, and its backslash escapes the quote.
  refused('contract', "SELECT E'a'\n'\\'; DROP TABLE kv; --';", /follows another/);
  refused('contract', "SELECT 'a' -- remark\n 'b';", /follows another/);
  parse('expand', "SELECT 'a', 'b';");
  // A letter beyond ASCII belongs to the word, so no dollar quote starts here.
  refused('expand', 'CREATE TABLE a\u20ac$$ (x int); DROP TABLE kv; CREATE TABLE b\u20ac$$ (x int);');
});

test('sqlite reads its own quotes, and indexes on existing tables only lock a file that has one writer anyway', () => {
  parse('expand', 'CREATE TABLE [x;y] (`a;b` text) STRICT, WITHOUT ROWID; CREATE INDEX i ON kv (key); /* /* */ SELECT 1;', 'sqlite');
  refused('expand', 'CREATE TABLE [a\'b] (x int); DROP TABLE kv; CREATE TABLE [\'] (x int);', /DROP/, 'sqlite');
  refused('expand', 'CREATE UNIQUE INDEX i ON kv (key);', /UNIQUE/, 'sqlite');
  const trigger = 'CREATE TRIGGER t AFTER INSERT ON kv BEGIN DELETE FROM kv; SELECT 1; END;';
  for (const sql of [trigger, "SELECT load_extension('x');", 'PRAGMA writable_schema = ON;', "ATTACH 'x' AS y;"]) for (const phase of PHASES) refused(phase, sql, /-- accept/, 'sqlite');
  assert.equal(parse('expand', `${REASON}\n${trigger}\nCREATE TABLE x (a int);`, 'sqlite').statements.length, 2);
});

test('outside a transaction there may be one index, built or dropped so that it can be repeated', () => {
  const online = (sql: string, phase: MigrationPhase = 'expand'): unknown => parse(phase, `-- transaction: none\n${sql}`).index;
  assert.deepEqual(online('CREATE INDEX CONCURRENTLY by_key ON kv (key);'), { name: 'by_key', action: 'create', table: 'kv', unique: false, rest: ' (key)' });
  assert.deepEqual(online('CREATE UNIQUE INDEX CONCURRENTLY "By Key" ON ameen."K v" USING btree (key) WHERE key > \'\' ;', 'contract'), { name: 'By Key', action: 'create', table: 'ameen."K v"', unique: true, rest: " USING btree (key) WHERE key > ''" });
  assert.deepEqual(online('DROP INDEX CONCURRENTLY IF EXISTS ameen.by_key;', 'contract'), { name: 'by_key', action: 'drop', table: '', unique: false, rest: '' });
  refused('expand', '-- transaction: none\nDROP INDEX CONCURRENTLY IF EXISTS i;', /contract/);
  refused('expand', '-- transaction: none\nCREATE UNIQUE INDEX CONCURRENTLY i ON kv (key);', /UNIQUE/);
  refused('contract', '-- transaction: none\nCREATE INDEX CONCURRENTLY i ON kv (f(key));', /function/);
  for (const sql of ['CREATE TABLE x (a int);', 'CREATE INDEX i ON kv (key);', 'DROP INDEX CONCURRENTLY i;', '', 'CREATE INDEX CONCURRENTLY i ON kv (key); SELECT 1;']) refused('contract', `-- transaction: none\n${sql}`, /one CREATE INDEX CONCURRENTLY/);
  refused('expand', '-- transaction: none\nCREATE INDEX i ON kv (key);', /only for PostgreSQL/, 'sqlite');
});

test('the tokenizer tells code, text and comments apart', () => {
  const kinds = tokenize(`SELECT a.b, 'it''s', E'\\'', $$x;$$, "q""q", 1.5e3 -- end\n;`, 'postgres').map(({ kind, value }) => [kind, value]);
  assert.deepEqual(kinds, [
    ['word', 'SELECT'], ['word', 'a'], ['symbol', '.'], ['word', 'b'], ['symbol', ','], ['text', "it's"], ['symbol', ','], ['text', "'"], ['symbol', ','], ['text', 'x;'],
    ['symbol', ','], ['name', 'q"q'], ['symbol', ','], ['number', '1.5e3'], ['comment', '-- end'], ['symbol', ';'],
  ]);
  assert.equal(statementsOf(tokenize("SELECT ';'; ; SELECT 2", 'sqlite'), 'sqlite').length, 2);
  assert.deepEqual(parse('expand', "CREATE TABLE a (x int) -- first\n;; /* second */ SELECT ';' ;").statements, ['CREATE TABLE a (x int)', "SELECT ';'"]);
});
