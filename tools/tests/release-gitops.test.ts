/** A release is proposed to a GitOps repository by a branch and a request, against a repository on this disk. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeChart } from '../release/chart.mjs';
import { upgradeStep } from '../release/deploy.mjs';
import { propose } from '../release/gitops.mjs';

const [OLD, NEW] = [`sha256:${'1'.repeat(64)}`, `sha256:${'2'.repeat(64)}`];
const VALUES = 'reader: { mode: closed }\n';
const KEYS = '{\n  "id": "0123456789abcdef",\n  "keys": []\n}\n';

function git(cwd: string, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=true', ...args], { cwd, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  return stdout.trim();
}
/** The directory of a release, as the commands of the guide leave it. */
function released(folder: string, version: string, digest: string, keys = KEYS): string {
  const at = join(folder, `release-${version}-${digest.slice(7, 9)}`);
  mkdirSync(join(at, 'deploy/helm'), { recursive: true });
  writeChart(join(at, 'deploy/helm/ameen'), { version, image: 'ghcr.io/a/b', digest });
  writeFileSync(join(at, 'IMAGE'), `ghcr.io/a/b@${digest}\n`);
  writeFileSync(join(at, 'pack-keys.json'), keys);
  return at;
}
function hub(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-hub-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const [work, bare] = [join(folder, 'work'), join(folder, 'hub.git')];
  mkdirSync(join(work, 'clusters/one/other'), { recursive: true });
  writeFileSync(join(work, 'clusters/one/values.yaml'), VALUES);
  writeFileSync(join(work, 'clusters/one/other/Chart.yaml'), 'name: other\n');
  // The first one was put there by hand, and has a file the next release has not.
  writeChart(join(work, 'clusters/one/ameen'), { version: '1.0.0', image: 'ghcr.io/a/b', digest: OLD });
  writeFileSync(join(work, 'clusters/one/ameen/templates/gone.yaml'), '# of before\n');
  mkdirSync(join(folder, 'outside'));
  writeFileSync(join(folder, 'outside/Chart.yaml'), 'name: ameen\n');
  git(work, 'init', '--quiet', '--initial-branch', 'main');
  try {
    symlinkSync(join(folder, 'outside'), join(work, 'link'), 'dir');
  } catch {
    // Windows wants a right for it; the other systems try the link.
  }
  git(work, 'add', '--all');
  git(work, 'commit', '--quiet', '--message', 'begin');
  git(work, 'branch', 'live');
  git(folder, 'clone', '--quiet', '--bare', work, bare);
  const asked: Record<string, string>[] = [];
  const request = (version = '1.2.3', over: object = {}): string => propose({ repository: bare, path: 'clusters/one/ameen', release: released(folder, version, NEW), version, open: (one: Record<string, string>) => (asked.push(one), 'asked'), ...over });
  const show = (branch: string, file: string): string => spawnSync('git', ['show', `${branch}:clusters/one/${file}`], { cwd: bare, encoding: 'utf8' }).stdout;
  return { folder, bare, asked, request, show };
}

test('a release comes whole: the chart with its version, the digest of its image and the keys of its packs, in one request, and main is as it was', (t) => {
  const { folder, bare, asked, request, show } = hub(t);
  const before = git(bare, 'rev-parse', 'main');
  assert.equal(request(), 'asked');
  assert.equal(git(bare, 'rev-parse', 'main'), before);
  assert.match(show('ameen-1.2.3', 'ameen/Chart.yaml'), new RegExp(`^version: 1\\.2\\.3$[^]*ameen/image-digest: ${NEW}`, 'm'));
  assert.ok(show('ameen-1.2.3', 'ameen/values.yaml').includes(`  name: ghcr.io/a/b\n  digest: ${NEW}\n`));
  const keys = /^packKeys: (.*)$/m.exec(show('ameen-1.2.3', 'ameen/values.yaml'))?.[1] ?? '';
  assert.deepEqual(JSON.parse(JSON.parse(keys) as string), JSON.parse(KEYS));
  assert.equal(show('ameen-1.2.3', 'ameen/templates/gone.yaml'), '', 'nothing of the chart before is left');
  assert.deepEqual(git(bare, 'diff', '--name-only', 'main', 'ameen-1.2.3').split('\n').filter((name) => !name.startsWith('clusters/one/ameen/')), []);
  assert.deepEqual([asked.length, asked[0]?.['base'], asked[0]?.['branch']], [1, 'main', 'ameen-1.2.3']);
  assert.match(asked[0]?.['body'] ?? '', new RegExp(NEW));
  // Another key of the packs alone is a change as well.
  assert.equal(request('1.2.4', { release: released(folder, '1.0.0', OLD, KEYS.replace('0123', '4567')) }), 'asked');
});

test('the first chart comes by a request as well, whole and with the keys of its packs, and the request says that it is the first', (t) => {
  const { bare, asked, request } = hub(t);
  assert.equal(request('1.2.3', { path: 'clusters/two/ameen' }), 'asked');
  const made = git(bare, 'diff', '--name-status', 'main', 'ameen-1.2.3').split('\n');
  assert.ok(made.length > 10 && made.every((line) => line.startsWith('A\tclusters/two/ameen/')), made.join());
  assert.match(git(bare, 'show', 'ameen-1.2.3:clusters/two/ameen/values.yaml'), /^packKeys: "\{.*0123456789abcdef/m);
  assert.match(asked[0]?.['body'] ?? '', /^\*\*The first chart in clusters\/two\/ameen\.\*\*/);
  request('1.2.4');
  assert.doesNotMatch(asked[1]?.['body'] ?? '', /first chart/);
});

test('the branch the clusters follow may have another name', (t) => {
  const { asked, request } = hub(t);
  request('1.2.3', { base: 'live' });
  assert.equal(asked[0]?.['base'], 'live');
  assert.throws(() => request('1.2.4', { base: 'none' }), /git/);
});

test('a branch that is there is not written over, and what is there already needs no request', (t) => {
  const { folder, bare, asked, request } = hub(t);
  request();
  const first = git(bare, 'rev-parse', 'ameen-1.2.3');
  assert.throws(() => request('1.2.3', { release: released(folder, '1.2.3', `sha256:${'3'.repeat(64)}`) }), /git/);
  assert.equal(git(bare, 'rev-parse', 'ameen-1.2.3'), first);
  git(bare, 'update-ref', 'refs/heads/main', first);
  assert.match(request('1.2.5', { release: join(folder, `release-1.2.3-${NEW.slice(7, 9)}`) }), /has this chart already: nothing to propose/);
  assert.equal(asked.length, 1);
});

test('only a chart of ours, inside of the repository, is replaced, and only by the chart of this release', (t) => {
  const { folder, bare, request } = hub(t);
  const links = spawnSync('git', ['ls-files', '--stage', 'link'], { cwd: join(folder, 'work'), encoding: 'utf8' }).stdout.startsWith('120000') ? ['link', 'link/new'] : [];
  for (const path of ['clusters/one', 'clusters/one/other', ...links]) assert.throws(() => request('1.2.3', { path }), /something else than a chart of ours/, path);
  assert.deepEqual(readdirSync(join(folder, 'outside')), ['Chart.yaml']);
  assert.throws(() => request('1.2.3', { path: 'clusters/one/values.yaml/x' }));
  for (const path of ['../outside', '.git', '', 'a//b', '/etc', 'clusters/../clusters/one/ameen']) assert.throws(() => request('1.2.3', { path }), /no directory/, path);
  for (const over of [{ version: '1.2.3 --x' }, { base: '--upload-pack=x' }]) assert.throws(() => request('1.2.3', { release: released(folder, '1.2.3', NEW), ...over }), /no version|no branch/);
  const mixed = released(folder, '1.2.7', NEW);
  writeFileSync(join(mixed, 'IMAGE'), `ghcr.io/a/b@${OLD}\n`);
  assert.throws(() => request('1.2.6', { release: mixed }), /the chart in .* is not for/);
  assert.equal(git(bare, 'branch', '--list', 'ameen-*'), '');
  assert.ok(readdirSync(join(folder, 'outside')).includes('Chart.yaml'));
});

test('GitHub deploys by the steps the guide has for a new release, and brings the front along first where there is one', () => {
  const alone = /^helm upgrade "\$serves" deploy\/helm\/ameen --namespace ameen .* --wait --timeout 10m$/;
  assert.match(upgradeStep(false), alone);
  const [leads = '', front = '', colour = ''] = upgradeStep(true).split('\n');
  assert.match(leads, /^leads=\$\(kubectl .*service ameen-front .*\) &&$/);
  assert.match(front, /^helm upgrade ameen-front .* --set "front\.to=\$leads"$/);
  assert.match(colour, alone);
});
