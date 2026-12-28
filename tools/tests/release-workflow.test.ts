/** The release workflow: what comes after what, and that each job compares what it is given. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { IMAGES } from '../lib/helm.mjs';
import { readWorkflow } from '../lib/workflow-yaml.mjs';
import { repoRoot } from './helpers.js';

type Plain = Record<string, any>;
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');
const { on, jobs } = readWorkflow(read('.github/workflows/release.yml')) as { on: Plain; jobs: Record<string, Plain> };
const job = (name: string): Plain => {
  assert.ok(jobs[name], `there is no job ${name}`);
  return jobs[name];
};
const needsOf = (name: string): string[] => [job(name)['needs'] ?? []].flat();
const before = (name: string): Set<string> => new Set(needsOf(name).flatMap((one) => [one, ...before(one)]));
const script = (name: string): string => (job(name)['steps'] as Plain[]).map(({ run = '' }) => run).join('\n');

test('a tag of a version starts a release, a person a rehearsal, and nobody else anything', () => {
  assert.deepEqual(Object.keys(on), ['push', 'workflow_dispatch']);
  assert.deepEqual(on['push'], { tags: ['v*'] });
  assert.equal(on['workflow_dispatch'].inputs.sign_with.default, 'key', 'nothing is written into the public log unless somebody chose it');
});

test('verify, build, scan, list of parts, sign, publish: each only after all that is before it', () => {
  const order = ['plan', 'verify', 'packs', 'build', 'join', 'scan', 'sbom', 'sign', 'publish', 'announce'];
  for (const [at, name] of order.entries()) assert.deepEqual(order.slice(0, at).filter((earlier) => !before(name).has(earlier)), [], `${name} does not wait for these`);
  assert.ok(before('sbom').has('try') && !before('scan').has('try') && !before('try').has('scan'), 'trying and scanning go on at the same time');
  assert.deepEqual(Object.keys(jobs).sort(), [...order, 'try'].sort());
  assert.equal(job('verify')['uses'], './.github/workflows/verify.yml');
  for (const name of Object.keys(jobs)) if (name !== 'announce') assert.equal(job(name)['if'], undefined, `${name} can be left out`);
});

test('verify.yml can be started by a release, and nothing in it is left out then', () => {
  const verify = readWorkflow(read('.github/workflows/verify.yml')) as { on: Plain; jobs: Record<string, Plain> };
  assert.ok('workflow_call' in verify.on);
  assert.deepEqual(Object.keys(verify.jobs), ['verify', 'browser', 'image', 'cluster']);
  for (const [name, one] of Object.entries(verify.jobs)) assert.ok(one['if'] === undefined && (one['steps'] as Plain[]).every((step) => step['if'] === undefined), name);
});

test('what a job takes from another is compared with what that one said, and the image is built once for each architecture', () => {
  const given: Record<string, string[]> = { build: ['packs'], try: ['packs', 'join'], scan: ['join'], sbom: ['packs', 'join'], sign: ['sbom', 'join'], publish: ['sign'], announce: ['sign'] };
  for (const [name, from] of Object.entries(given)) {
    const takes = [...script(name).matchAll(/archive\.mjs take "\$RUNNER_TEMP\/in\/\w+\.tar" "\$(\w+)"/g)].map(([, variable = '']) => variable);
    const environment = Object.assign({}, ...(job(name)['steps'] as Plain[]).map(({ env = {} }) => env)) as Record<string, string>;
    assert.deepEqual(takes.map((variable) => environment[variable]).sort(), from.map((one) => `\${{ needs.${one}.outputs.sha256 }}`).sort(), name);
    assert.ok(from.every((one) => needsOf(name).includes(one)), `${name} asks for the output of a job it does not name`);
  }
  assert.match(script('join'), /sha256sum --check --strict/);
  for (const name of ['try', 'scan', 'sbom', 'sign', 'publish']) assert.equal(job(name)['env'].DIGEST, '${{ needs.join.outputs.digest }}', name);
  for (const name of ['try', 'scan', 'sbom', 'sign']) assert.match(script(name), /join\.mjs load/, name);
  assert.match(script('try'), /test-image\.mjs --image "\$STAGE@\$DIGEST"/);
  const builds = Object.keys(jobs).filter((name) => job(name)['steps'] && /docker (?:buildx )?build\b/.test(script(name)));
  assert.deepEqual(builds, ['build']);
  assert.deepEqual(job('build')['strategy'].matrix.include, [{ architecture: 'amd64', machine: 'ubuntu-24.04' }, { architecture: 'arm64', machine: 'ubuntu-24.04-arm' }]);
});

test('the private key is in one job, which builds no image and signs nothing before the commit was verified', () => {
  const holds = Object.keys(jobs).filter((name) => /secrets\.PACK_KEY/.test(JSON.stringify(job(name))));
  assert.deepEqual(holds, ['packs']);
  assert.ok(needsOf('packs').includes('verify'));
  assert.doesNotMatch(script('packs'), /docker|set -x|echo "?\$PACK_KEY|cat .*pack_key/);
  const step = (job('packs')['steps'] as Plain[]).find(({ env }) => env?.PACK_KEY !== undefined);
  assert.equal(step?.['if'], "needs.plan.outputs.kind == 'release'");
  assert.match(script('build'), /--build-arg PACKS=signed/);
});

test('a rehearsal has no environment, no password, and signs by GitHub only when that was chosen', () => {
  for (const name of ['packs', 'publish']) assert.equal(job(name)['environment'], '${{ needs.plan.outputs.environment }}', name);
  const login = (job('publish')['steps'] as Plain[]).find(({ env }) => env?.PASSWORD !== undefined);
  assert.equal(login?.['if'], "needs.plan.outputs.kind == 'release'");
  const signs = (job('sign')['steps'] as Plain[]).find(({ env }) => env?.SIGN_WITH !== undefined);
  assert.equal(signs?.['env'].SIGN_WITH, "${{ needs.plan.outputs.kind == 'release' && 'github' || inputs.sign_with }}");
  assert.equal(job('announce')['if'], "needs.plan.outputs.kind == 'release'");
});

test('the jobs that sign, publish and announce run programs with a checksum and scripts that need no package', () => {
  const scripts = readdirSync(join(repoRoot, 'tools/release')).filter((name) => name.endsWith('.mjs'));
  assert.ok(scripts.length > 8);
  for (const name of scripts) {
    const from = [...read(`tools/release/${name}`).matchAll(/(?:^import [^;]*?from |import\()'([^']+)'/gm)].map(([, path = '']) => path);
    assert.deepEqual(from.filter((path) => !/^(?:node:|\.\/)/.test(path)), [], name);
  }
  const table = read('tools/release/tools.sh');
  assert.match(table, /^fetch\(\) \{ curl --fail .*--proto '=https'.* && echo "\$3 {2}\$1" \| sha256sum --check --strict; \}$/m);
  const lines = [...table.matchAll(/^ {4}(\w+)-(amd64|arm64)\) (.*) ;;$/gm)];
  assert.ok(lines.length >= 11);
  for (const [, name, , command = ''] of lines) assert.match(command, new RegExp(`^fetch ${name}\\S* (?:\\$github|https://)\\S+ [0-9a-f]{64}$`));
  assert.equal([...table.matchAll(/curl/g)].length, 1);
  assert.ok(table.includes(`helm-v${/:([\d.]+)@/.exec(IMAGES.helm)?.[1]}-linux-amd64`), 'the Helm the chart is tried with');
  // Which programs a job asks for is on the list, for its kind of machine.
  const known = new Set(lines.map(([, name, machine]) => `${name}-${machine}`));
  for (const name of Object.keys(jobs)) for (const [, names = ''] of job(name)['steps'] ? script(name).matchAll(/tools\.sh "\$RUNNER_TEMP\/bin" (.*)$/gm) : []) for (const tool of names.split(' ')) assert.ok(known.has(`${tool}-amd64`), tool);
});

test('a program that is not on the list, or a file that is another, is not taken', { skip: process.platform === 'win32' ? 'needs a system whose shell says x86_64 or aarch64' : false }, () => {
  const { status, stderr } = spawnSync('sh', [join(repoRoot, 'tools/release/tools.sh'), '/tmp/ameen-tools-none', 'somebody'], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stderr, /somebody is not on the list/);
});

test('nothing that is released comes out of a cache, which another branch may have filled', () => {
  const steps = Object.values(jobs).flatMap(({ steps = [] }) => steps as Plain[]);
  assert.ok(!steps.some(({ uses = '' }) => uses.startsWith('actions/cache')));
  for (const { with: words = {} } of steps.filter(({ uses = '' }) => uses.startsWith('actions/setup-node'))) assert.ok(words['cache'] === undefined && words['package-manager-cache'] === false, JSON.stringify(words));
  assert.doesNotMatch(read('.github/workflows/release.yml'), /cache-from|cache-to/);
});
