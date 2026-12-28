/** A release is proposed to a GitOps repository by a branch and a request, against a repository on this disk. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { upgradeStep } from '../release/deploy.mjs';
import { nameImage, propose } from '../release/gitops.mjs';

const [OLD, NEW] = [`sha256:${'1'.repeat(64)}`, `sha256:${'2'.repeat(64)}`];
const VALUES = `# ours\nreader: { mode: closed }\nimage:\n  name: ghcr.io/a/b   # from the release\n  digest: ${OLD}\n  pullSecrets: []\nother:\n  digest: ${OLD}\n`;

function git(cwd: string, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=true', ...args], { cwd, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  return stdout.trim();
}
function hub(t: TestContext, values = VALUES) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-hub-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const [work, bare] = [join(folder, 'work'), join(folder, 'hub.git')];
  mkdirSync(join(work, 'clusters/one'), { recursive: true });
  writeFileSync(join(work, 'clusters/one/values.yaml'), values);
  writeFileSync(join(folder, 'outside.yaml'), values);
  git(work, 'init', '--quiet', '--initial-branch', 'main');
  try {
    symlinkSync(join(folder, 'outside.yaml'), join(work, 'link.yaml'));
  } catch {
    // Windows wants a right for it; the other systems try the link.
  }
  git(work, 'add', '--all');
  git(work, 'commit', '--quiet', '--message', 'begin');
  git(folder, 'clone', '--quiet', '--bare', work, bare);
  const asked: Record<string, string>[] = [];
  const request = (version = '1.2.3', over: object = {}): string => propose({ repository: bare, file: 'clusters/one/values.yaml', image: `ghcr.io/a/b@${NEW}`, version, open: (one: Record<string, string>) => (asked.push(one), 'asked'), ...over });
  return { bare, asked, request, main: () => git(bare, 'rev-parse', 'main'), show: (branch: string) => spawnSync('git', ['show', `${branch}:clusters/one/values.yaml`], { cwd: bare, encoding: 'utf8' }).stdout };
}

test('the new image comes by a branch and a request; main is as it was, and nothing else in the file is another', (t) => {
  const { bare, asked, request, main, show } = hub(t);
  const before = main();
  assert.equal(request(), 'asked');
  assert.equal(main(), before);
  assert.equal(show('main'), VALUES);
  assert.equal(show('ameen-1.2.3'), VALUES.replace(OLD, NEW));
  assert.deepEqual(git(bare, 'diff', '--name-only', 'main', 'ameen-1.2.3'), 'clusters/one/values.yaml');
  assert.deepEqual([asked.length, asked[0]?.['base'], asked[0]?.['branch']], [1, 'main', 'ameen-1.2.3']);
  assert.match(asked[0]?.['body'] ?? '', new RegExp(NEW));
});

test('a branch that is there is not written over, and an image that is named already needs no request', (t) => {
  const { bare, asked, request, show } = hub(t);
  request();
  const first = git(bare, 'rev-parse', 'ameen-1.2.3');
  assert.throws(() => request('1.2.3', { image: `ghcr.io/a/b@sha256:${'3'.repeat(64)}` }), /git/);
  assert.equal(git(bare, 'rev-parse', 'ameen-1.2.3'), first);
  assert.match(request('1.2.4', { image: `ghcr.io/a/b@${OLD}` }), /names ghcr\.io\/a\/b@sha256:1+ already/);
  assert.equal(show('ameen-1.2.4'), '');
  assert.equal(asked.length, 1);
});

test('a file that is not there, or lies outside of the repository, is refused and nothing is pushed', (t) => {
  const { bare, request } = hub(t);
  for (const file of ['none.yaml', '../outside.yaml', 'link.yaml', '.git/config']) assert.throws(() => request('1.2.3', { file }), /has no file/, file);
  for (const over of [{ version: '1.2.3 --x' }, { base: '--upload-pack=x' }]) assert.throws(() => request('1.2.3', over), /no version|no branch/);
  assert.equal(git(bare, 'branch', '--list'), '* main');
});

test('only the image of the first level is named anew, and a file that is not clear is refused', () => {
  assert.equal(nameImage('image:\r\n  name: "x"\r\n  digest: ""\r\n', `y/z@${NEW}`), `image:\r\n  name: y/z\r\n  digest: ${NEW}\r\n`);
  for (const [text, says] of [['a: 1\n', /0 blocks/], ['image: { name: x }\n', /0 blocks/], ['image:\n  name: x\n', /0 lines "digest:"/], [`image:\n  name: x\n  digest: a\n  acceptTag: latest\n`, /acceptTag/], ['image:\n  name: x\n  digest: a\nimage:\n  name: x\n  digest: a\n', /2 blocks/]] as const) assert.throws(() => nameImage(text, `y/z@${NEW}`), says);
  assert.throws(() => nameImage(VALUES, 'y/z:latest'), /not an image with its digest/);
});

test('GitHub deploys by the step the guide has for a new release', () => assert.match(upgradeStep(), /^helm upgrade ameen deploy\/helm\/ameen --namespace ameen .* --wait --timeout 10m$/));
