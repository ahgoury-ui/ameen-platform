/** The notes of a release say what is in the repository, and the chart of a release names its image. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeChart } from '../release/chart.mjs';
import { migrationsSince, notesOf, plain, releaseBefore } from '../release/notes.mjs';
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
  assert.match(said(third, root), /- `0003_less` \(contract\)[^]*\*\*One of them removes something\.\*\* Bring v1\.0\.0 everywhere first/);
  git('tag', 'v1.1.0');
  assert.match(said(commit('nothing about the schema'), root), /## Changes of the schema\n\nNone\./);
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
  assert.throws(() => writeChart(join(folder, 'other'), { version: '1.2.3', image: 'ghcr.io/a/b', digest: 'latest' }), /no digest/);
});

test('the provenance names the workflow, the commit and the bases of the image by their digests', () => {
  const said = provenance({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'a/b', GITHUB_REF: 'refs/tags/v1.2.3', REVISION: 'abc', GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '1' });
  assert.equal(said.runDetails.builder.id, 'https://github.com/a/b/.github/workflows/release.yml@refs/tags/v1.2.3');
  const [source, ...bases] = said.buildDefinition.resolvedDependencies;
  assert.deepEqual(source, { uri: 'git+https://github.com/a/b@refs/tags/v1.2.3', digest: { gitCommit: 'abc' } });
  assert.deepEqual(bases.map(({ uri }) => uri), ['docker://docker.io/library/node:24-trixie-slim', 'docker://gcr.io/distroless/nodejs24-debian13:nonroot']);
});
