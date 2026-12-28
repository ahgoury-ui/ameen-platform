/** The programs of a release from beginning to end, with stand-ins for what they start: each stops where it must, and before it did anything. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import { servingOf } from '../release/deploy.mjs';
import { changesFor } from '../release/publish.mjs';
import { repoRoot } from './helpers.js';

const [INDEX, AMD64, ARM64, CHART] = ['1', '2', '3', '4'].map((char) => `sha256:${char.repeat(64)}`) as [string, string, string, string];
const LOCAL = 'localhost:5000/published/ameen-platform';

function start(t: TestContext, args: readonly string[], told: object, env: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-programs-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(folder, 'told'), JSON.stringify({ index: INDEX, amd64: AMD64, arm64: ARM64, image: LOCAL, version: '1.2.3', ...told }));
  writeFileSync(join(folder, 'calls'), '');
  const signed = join(folder, 'signed');
  mkdirSync(join(signed, 'files'), { recursive: true });
  const image = env['IMAGE_NAME'] ?? '';
  for (const [name, text] of [['IMAGE', `${image}@${INDEX}`], ['CHART', `${image}/ameen@${CHART}`], ['pack-keys.json', '{}'], ['SHA256SUMS', 'sums']] as const) writeFileSync(join(signed, 'files', name), text);
  if (env['KIND'] === 'rehearsal') writeFileSync(join(signed, 'rehearsal.pub'), 'x');
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', pathToFileURL(join(repoRoot, 'tools/tests/release-stand-ins.mjs')).href, ...args.map((one) => one.replace('<signed>', signed).replace('<out>', join(folder, 'out')))], {
    cwd: repoRoot, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', GITHUB_STEP_SUMMARY: '', STAND_INS: join(folder, 'told'), CALLS: join(folder, 'calls'), DIGEST: INDEX, VERSION: '1.2.3', GITHUB_REPOSITORY: 'some/where', GITHUB_REF: 'refs/tags/v1.2.3', ...env },
  });
  const calls = readFileSync(join(folder, 'calls'), 'utf8').trim().split('\n').filter((line) => line !== '').map((line) => (JSON.parse(line) as string[]).join(' '));
  return { status, said: `${stdout}${stderr}`, calls, did: (words: RegExp) => calls.filter((call) => words.test(call)).length };
}

/** The answer of ghcr.io to a stranger who asks for a package that does not exist. */
const DENIED = 'Error response from registry: denied: requested access to the resource is denied';
const scan = (t: TestContext, told: object = {}) => start(t, ['tools/release/scan.mjs', '<out>'], told, {});
test('the scan: the old package that is planted must be found, both images are looked at, and a finding ends it with a failure', (t) => {
  const good = scan(t);
  assert.equal(good.status, 0, good.said);
  assert.equal(good.did(/^grype .*registry:/), 3);
  assert.ok(good.calls.filter((call) => call.startsWith('grype ')).every((call) => call.includes('--config') && call.includes('no-settings.yaml')), 'no settings of the directory it runs in');
  const blind = scan(t, { blind: true });
  assert.ok(blind.status === 1 && /does not find lodash 4\.17\.4, which was planted/.test(blind.said), blind.said);
  for (const weak of [AMD64, ARM64]) {
    const { status, said } = scan(t, { weak });
    assert.ok(status === 1 && /STOPS: CVE-of-left-pad/.test(said) && /known weaknesses stop this release/.test(said), said);
  }
});

const publish = (t: TestContext, told: object = {}, kind = 'rehearsal', env: object = {}) => {
  const image = kind === 'release' ? 'ghcr.io/some/where' : LOCAL;
  return start(t, ['tools/release/publish.mjs', '<signed>'], { image, ...told }, { KIND: kind, IMAGE_NAME: image, ...env });
};
test('published: copied, checked with the commands of the guide, the chart taken as a customer does, and only then named', (t) => {
  for (const kind of ['rehearsal', 'release']) {
    const { status, said, calls, did } = publish(t, {}, kind);
    assert.equal(status, 0, said);
    assert.equal(did(/^oras tag /), 2);
    const first = (words: RegExp): number => calls.findIndex((call) => words.test(call));
    assert.ok(first(/^oras cp /) < first(/^sh .*cosign/s) && first(/^sh .*cosign/s) < first(/^sh .*helm pull/s) && first(/^sh .*helm pull/s) < first(/^oras tag /), calls.join('\n'));
  }
  assert.equal(publish(t).did(/^sh .*cosign/s), 6, 'the release, and five that must be refused');
});
test('nothing is named when the commands of the guide refuse it, or the chart is for another image', (t) => {
  for (const [told, says] of [[{ refused: true }, /the commands of the guide refuse this release/], [{ chartFor: AMD64 }, /does not name this image/]] as const) for (const kind of ['rehearsal', 'release']) {
    const { status, said, did } = publish(t, told, kind);
    assert.ok(status === 1 && says.test(said), said);
    assert.equal(did(/^oras tag /), 0);
  }
});
for (const unnoticed of ['file', 'sums', 'changed', 'foreign', 'signer']) test(`a rehearsal fails when a customer would not notice: ${unnoticed}`, (t) => {
  const { status, said, did } = publish(t, { unnoticed });
  assert.ok(status === 1 && /not refused: /.test(said), said);
  assert.equal(did(/^oras tag /), 0);
});
test('a version is never changed: one that is there is found before anything is copied, and again before it is named', (t) => {
  const image = 'ghcr.io/some/where';
  for (const name of [`${image}:1.2.3`, `${image}/ameen:1.2.3`]) {
    const { status, said, did } = publish(t, { taken: { [name]: AMD64 } }, 'release');
    assert.ok(status === 1 && /is there already.*A version is never changed/.test(said), said);
    assert.equal(did(/^oras (?:cp|tag)|^sh /), 0);
    const early = start(t, ['tools/release/version.mjs'], { taken: { [name]: AMD64 } }, { IMAGE_NAME: image });
    assert.ok(early.status === 1 && /is there already/.test(early.said), early.said);
  }
  assert.equal(publish(t, { taken: { [`${image}:1.2.3`]: INDEX, [`${image}/ameen:1.2.3`]: CHART } }, 'release').status, 0, 'the second half of a run that failed goes on');
  assert.equal(start(t, ['tools/release/version.mjs'], { silent: DENIED }, { IMAGE_NAME: image }).status, 0, 'a registry that does not know the package yet');
  const between = publish(t, { takenLate: { [`${image}:1.2.3`]: AMD64 } }, 'release');
  assert.ok(between.status === 1 && /A version is never changed/.test(between.said) && between.did(/^oras tag /) === 0, between.said);
  for (const silent of ['response status code 500', 'unauthorized: authentication required', 'dial tcp: i/o timeout']) {
    const { status, said, did } = publish(t, { silent }, 'release');
    assert.ok(status === 1 && /the registry does not say whether/.test(said) && did(/^oras (?:cp|tag)|^sh /) === 0, said);
    assert.equal(start(t, ['tools/release/version.mjs', '--strict'], { silent }, { IMAGE_NAME: image }).status, 1);
  }
  // Of a package that is not there yet ghcr.io says that, and of one that is another's. It never gets a name for it.
  const denied = publish(t, { silent: DENIED }, 'release');
  assert.ok(denied.status === 1 && /the registry does not say what/.test(denied.said) && denied.did(/^oras cp /) > 0 && denied.did(/^oras tag /) === 0, denied.said);
  const asked = start(t, ['tools/release/version.mjs', '--strict'], { silent: DENIED }, { IMAGE_NAME: image });
  assert.ok(asked.status === 0 && /"denied":true[^]*a release goes on/.test(asked.said), asked.said);
  assert.equal(asked.did(/^oras resolve /), asked.calls.length, 'it only reads');
});
test('the name of a branch does not get into a command', () => {
  assert.deepEqual(changesFor('nowhere', 'refs/heads/wp-14c-release/x.1'), [['@refs/tags/v$version', '@refs/heads/wp-14c-release/x.1']]);
  for (const ref of ['refs/heads/x$(touch${IFS}INJECTED)', 'refs/heads/x`id`', 'refs/heads/x"', "refs/heads/x'", 'refs/heads/x y', 'refs/heads/x\nid', 'refs/pull/1/merge']) assert.throws(() => changesFor('nowhere', ref), /cannot be part of a command/);
});

const service = (own: string, to = own): object => ({ metadata: { labels: { 'app.kubernetes.io/name': 'ameen', 'app.kubernetes.io/instance': own } }, spec: { selector: { 'app.kubernetes.io/instance': to } } });
const list = (...items: object[]) => ({ items: [{ metadata: {}, spec: {} }, ...items] });
const deploy = (t: TestContext, how: string, told: object = {}) => start(t, ['tools/release/deploy.mjs', how], { services: list(service('ameen')), ...told }, { VALUES: 'a: 1', KUBECONFIG_TEXT: 'x', GITOPS_REPOSITORY: 'some/config', GITOPS_PATH: 'clusters/one/ameen' });
test('GitHub deploys nothing that the commands of the guide refuse, and touches neither cluster nor repository then', (t) => {
  const good = deploy(t, 'cluster');
  assert.equal(good.status, 0, good.said);
  assert.equal(good.did(/^sh .*cosign.*helm pull/s), 1);
  assert.equal(good.did(/^sh .*helm upgrade "\$serves"/s), 1);
  for (const how of ['cluster', 'gitops']) {
    const { status, said, did } = deploy(t, how, { refused: true });
    assert.ok(status === 1 && /the commands of the guide refuse this release/.test(said), said);
    assert.equal(did(/^kubectl|helm upgrade|^git /), 0, how);
  }
});
test('it brings a release to the one that serves, whatever its name, and to nobody while two colours are there', (t) => {
  assert.deepEqual(servingOf(list(service('ameen'))), { serves: 'ameen', front: false });
  assert.deepEqual(servingOf(list(service('ameen-green'), service('ameen-front', 'ameen-green'))), { serves: 'ameen-green', front: true });
  assert.equal(deploy(t, 'cluster', { services: list(service('ameen-green'), service('ameen-front', 'ameen-green')) }).did(/^sh .*helm upgrade ameen-front .*front\.to=\$leads.*helm upgrade "\$serves"/s), 1);
  assert.equal(deploy(t, 'cluster').did(/ameen-front/), 0);
  for (const services of [list(), list(service('ameen-front', 'ameen')), list(service('ameen'), service('ameen-green')), list(service('ameen'), service('ameen-green'), service('ameen-front', 'ameen-green')), list(service('ameen'), service('ameen-front', 'ameen-green')), list(service('ameen'), service('another', 'ameen'))]) {
    assert.throws(() => servingOf(services), /not one release that serves/);
    assert.equal(deploy(t, 'cluster', { services }).did(/helm upgrade/), 0);
  }
});
