/** The notes of a release say what is in the repository, and the chart of a release names its image. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadMigrations, parseMigration } from '../../packages/store/src/sql/migrations.js';
import { holdKeys, writeChart } from '../release/chart.mjs';
import { acceptsMore, migrationsSince, notesOf, plain, releaseBefore } from '../release/notes.mjs';
import { provenance } from '../release/sign.mjs';

const POSTGRES = 'packages/store/migrations/postgres';

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ameen-notes-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args: string[]): string => {
    const { status, stdout, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  const commit = (message: string, files: Record<string, string> = {}): string => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    git('add', '--all');
    git('commit', '--quiet', '--allow-empty', '--message', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--initial-branch', 'main');
  return { root, git, commit };
}
const EXPAND = '-- phase: expand\n';
const said = (revision: string, at: string): string => notesOf({ version: '9.9.9', image: 'x/y@sha256:1', chart: 'x/y/ameen@sha256:2', revision, at });

test('the notes name each change of the schema since the release before with its phase, and what was merged', (t) => {
  const { root, git, commit } = repository(t);
  const first = commit('begin', { [`${POSTGRES}/0001_initial.sql`]: '-- phase: expand\nCREATE TABLE a (x int);\n' });
  assert.match(said(first, root), /The first release\.[^]*- `0001_initial` \(expand\)/);
  git('tag', 'v1.0.0');
  assert.equal(releaseBefore(first, root), undefined, 'a release is not the one before itself');
  const second = commit('Merge wp-1: thanks to @somebody <img src=x> [link](https://example.org)', { [`${POSTGRES}/0002_more.sql`]: '-- phase: expand\nCREATE TABLE b (x int);\n' });
  git('tag', 'v1.1.0-rc.1');
  const notes = said(second, root);
  assert.match(notes, /The release before is v1\.0\.0/);
  assert.match(notes, /- `0002_more` \(expand\)/);
  assert.doesNotMatch(notes, /0001_initial/);
  assert.match(notes, /the way back to v1\.0\.0 is open/);
  assert.doesNotMatch(notes, /@somebody|(?<!\\)<img|(?<!\\)\]\(/, 'nobody is called and nothing is drawn by the words of a commit');
  const third = commit('contract', { [`${POSTGRES}/0003_less.sql`]: '-- phase: contract\nDROP TABLE a;\n' });
  assert.match(said(third, root), /- `0003_less` \(contract\)[^]*\*\*One of them removes or changes something\.\*\* Bring v1\.0\.0 everywhere first/);
  git('tag', 'v1.1.0');
  assert.match(said(commit('nothing about the schema'), root), /## Changes of the schema\n\nNone\./);
});

test('the notes and the store agree on which accepted statements do more than add something', () => {
  const disturbs = (statement: string): boolean => parseMigration('0002_x.sql', `${EXPAND}-- accept: a reason that is long enough\n${statement};\n`, 'postgres').disturbs;
  for (const statement of ['DROP TABLE kv', 'ALTER TABLE kv ALTER COLUMN value SET NOT NULL', 'ALTER TABLE kv ADD CONSTRAINT c CHECK (version > 0)', 'ALTER TABLE kv RENAME TO kw', 'DELETE FROM kv', 'REVOKE SELECT ON kv FROM ameen_app', 'DROP POLICY p ON kv', 'CREATE POLICY p ON kv AS RESTRICTIVE USING (false)', 'CREATE OR REPLACE FUNCTION f() RETURNS text LANGUAGE sql AS $$ SELECT 1 $$', "DO $$ BEGIN DELETE FROM kv; END $$", 'CREATE UNIQUE INDEX i ON kv (key)']) {
    assert.ok(disturbs(statement), statement);
    assert.ok(acceptsMore(`${EXPAND}-- accept: a reason that is long enough\n${statement};\n`), `the notes of a release: ${statement}`);
  }
  for (const statement of ['GRANT SELECT, UPDATE, DELETE ON kv TO ameen_app', 'CREATE POLICY p ON kv FOR UPDATE USING (true)', "CREATE FUNCTION f() RETURNS text LANGUAGE sql AS $$ DELETE FROM kv $$"]) {
    assert.ok(!disturbs(statement), statement);
    assert.ok(!acceptsMore(`${EXPAND}-- accept: a reason that is long enough\n${statement};\n`), `the notes of a release: ${statement}`);
  }
  assert.ok(!parseMigration('0002_x.sql', `${EXPAND}CREATE TABLE a (x integer);\n`, 'postgres').disturbs);
  for (const one of loadMigrations('postgres')) assert.equal(one.phase === 'contract' || acceptsMore(one.sql), one.disturbs, one.version);
});

test('an accepted statement that removes something is named, though its file says expand', (t) => {
  const { root, git, commit } = repository(t);
  commit('begin', { [`${POSTGRES}/0001_initial.sql`]: `${EXPAND}CREATE TABLE a (x int);\n` });
  git('tag', 'v1.0.0');
  assert.match(said(commit('drop', { [`${POSTGRES}/0002_less.sql`]: `${EXPAND}-- accept: nobody uses it any more\nDROP TABLE a;\n` }), root), /- `0002_less` \(expand, with a statement that does more than add\)[^]*\*\*One of them removes or changes something/);
});

test('a migration of the release before that was changed or removed stops the release, and so does one without a phase', (t) => {
  const { root, git, commit } = repository(t);
  commit('begin', { [`${POSTGRES}/0001_initial.sql`]: '-- phase: expand\nCREATE TABLE a (x int);\n', 'packages/store/migrations/sqlite/0001_initial.sql': '-- phase: expand\nCREATE TABLE a (x int);\n' });
  git('tag', 'v1.0.0');
  const bare = commit('no phase', { [`${POSTGRES}/0002_x.sql`]: 'CREATE TABLE b (x int);\n' });
  assert.throws(() => migrationsSince('v1.0.0', bare, root), /0002_x\.sql does not say its phase/);
  const edited = commit('edit', { 'packages/store/migrations/sqlite/0001_initial.sql': '-- phase: expand\nCREATE TABLE a (x bigint);\n' });
  assert.throws(() => migrationsSince('v1.0.0', edited, root), /changed or removed.*sqlite\/0001_initial\.sql/);
});

test('words of a commit stay words', () => assert.equal(plain('a `b` #1 @c'), 'a \\`b\\` \\#1 @\u200bc'));

test('the chart of a release has its version and names the image by its digest, and a chart that has changed is noticed', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-chart-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const digest = `sha256:${'c'.repeat(64)}`;
  writeChart(join(folder, 'ameen'), { version: '1.2.3-rc.1', image: 'ghcr.io/a/b', digest });
  const read = (name: string): string => readFileSync(join(folder, 'ameen', name), 'utf8').replaceAll('\r\n', '\n');
  assert.match(read('Chart.yaml'), /^version: 1\.2\.3-rc\.1$[^]*^appVersion: "1\.2\.3-rc\.1"$/m);
  assert.ok(read('values.yaml').includes(`image:\n  name: ghcr.io/a/b\n  digest: ${digest}\n`));
  assert.ok(read('Chart.yaml').endsWith(`\nannotations:\n  ameen/image-digest: ${digest}\n`), 'by which the chart refuses values that name another');
  // For whoever follows a directory: the keys are in the chart, as the text that Helm would read from their file.
  holdKeys(join(folder, 'ameen'), '{ "keys": [{ "id": "a\\"b" }] }\n');
  const line = /^packKeys: (.*)$/m.exec(read('values.yaml'))?.[1] ?? '';
  assert.deepEqual(JSON.parse(JSON.parse(line)), { keys: [{ id: 'a"b' }] });
  assert.throws(() => writeChart(join(folder, 'other'), { version: '1.2.3', image: 'ghcr.io/a/b', digest: 'latest' }), /no digest/);
});

test('the provenance names the workflow, the commit and the bases of the image by their digests', () => {
  const said = provenance({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'a/b', GITHUB_REF: 'refs/tags/v1.2.3', REVISION: 'abc', GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '1' });
  assert.equal(said.runDetails.builder.id, 'https://github.com/a/b/.github/workflows/release.yml@refs/tags/v1.2.3');
  const [source, ...bases] = said.buildDefinition.resolvedDependencies;
  assert.deepEqual(source, { uri: 'git+https://github.com/a/b@refs/tags/v1.2.3', digest: { gitCommit: 'abc' } });
  assert.deepEqual(bases.map(({ uri }) => uri), ['docker://docker.io/library/node:24-trixie-slim', 'docker://gcr.io/distroless/nodejs24-debian13:nonroot']);
});
