/** What the guide says of a release: the commands are there, fit what the workflow makes, and end at the first thing that does not hold. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { COLOURS, STEPS as CLUSTER } from '../cluster/guide.js';
import { IDENTITY, STEPS } from '../release/guide.mjs';
import { ROOT } from './server-helpers.js';

const shell = process.platform === 'win32' ? join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../usr/bin/sh.exe') : 'sh';
const FILES = ['SHA256SUMS', 'SHA256SUMS.sigstore.json', 'IMAGE', 'CHART', 'NOTES.md', 'pack-keys.json', 'sbom-linux-amd64.cdx.json', 'sbom-linux-arm64.cdx.json'];

/** A directory with stand-ins for programs. Each writes how it was called into `calls`. */
function place(t: TestContext, programs: Readonly<Record<string, string>>) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-guide-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [work, bin] = [join(folder, 'work'), join(folder, 'bin')];
  for (const directory of [work, bin]) mkdirSync(directory);
  for (const [name, text] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$CALLS"\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const run = (step: string, env: Record<string, string> = {}) => {
    rmSync(join(folder, 'calls'), { force: true });
    const { status, stdout, stderr } = spawnSync(shell, ['-c', `PATH="$(cd ../bin && pwd):$PATH"; CALLS="$(cd .. && pwd)/calls"; export CALLS\n${step}`], { cwd: work, encoding: 'utf8', env: { ...process.env, PATH: [process.env['PATH'], join(shell, '..')].join(delimiter), ...env } });
    return { status, said: `${stdout}${stderr}`, calls: existsSync(join(folder, 'calls')) ? readFileSync(join(folder, 'calls'), 'utf8').trim().split('\n') : [] };
  };
  return { work, run };
}
const NAMES = 'version=1.2.3\nrepository=some/where\n';

test('a customer fetches exactly the files a release has', (t) => {
  assert.deepEqual(/\{(\S+)\}/.exec(STEPS.download)?.[1]?.split(','), FILES);
  const signer = readFileSync(join(ROOT, 'tools/release/sign.mjs'), 'utf8');
  for (const file of FILES) assert.ok(signer.includes(file.replace(/linux-\w+/, 'linux-${one}')), `${file} is not made by sign.mjs`);
  const { run } = place(t, { curl: '' });
  const { status, calls } = run(`${NAMES}${STEPS.download}`);
  assert.equal(status, 0);
  assert.match(calls[0] ?? '', /^curl --fail .*https:\/\/github\.com\/some\/where\/releases\/download\/v1\.2\.3\/\{SHA256SUMS,/);
});

test('it believes the workflow of this repository at the tag of the version alone, and ends at the first thing that does not hold', (t) => {
  assert.ok(STEPS.check.includes(IDENTITY));
  const { work, run } = place(t, { cosign: 'case "$*" in *"$WRONG"*) echo "cosign: refused" >&2; exit 1;; esac' });
  const digest = (name: string): string => `registry.example/${name}@sha256:${'0'.repeat(64)}`;
  writeFileSync(join(work, 'IMAGE'), `${digest('ameen')}\n`);
  writeFileSync(join(work, 'CHART'), `${digest('ameen/ameen')}\n`);
  const sums = run('sha256sum IMAGE CHART').said;
  writeFileSync(join(work, 'SHA256SUMS'), sums);
  const good = run(`${NAMES}${STEPS.check}`, { WRONG: 'nothing' });
  assert.equal(good.status, 0, good.said);
  assert.match(good.said, /some\/where 1\.2\.3 is whole and signed: registry\.example\/ameen@/);
  assert.equal(good.calls.length, 5);
  for (const call of good.calls) assert.ok(call.includes('--certificate-identity https://github.com/some/where/.github/workflows/release.yml@refs/tags/v1.2.3 --certificate-oidc-issuer https://token.actions.githubusercontent.com'), call);
  for (const wrong of ['verify-blob', 'verify --cert', 'cyclonedx', 'slsaprovenance1', digest('ameen/ameen')]) {
    const { status, said } = run(`${NAMES}${STEPS.check}`, { WRONG: wrong });
    assert.ok(status !== 0 && !said.includes('is whole'), `${wrong}: ${said}`);
  }
  writeFileSync(join(work, 'IMAGE'), `${digest('another')}\n`);
  const changed = run(`${NAMES}${STEPS.check}`, { WRONG: 'nothing' });
  assert.ok(changed.status !== 0 && !changed.said.includes('is whole'), changed.said);
  assert.equal(changed.calls.length, 1, 'nothing is asked about an image that a changed file names');
});

test('the switch changes one word, and nothing at all when the other colour has fewer pods ready', (t) => {
  const { run } = place(t, { helm: '', kubectl: 'case "$*" in *ameen-green-server*) printf %s "$GREEN";; *) printf %s "$BLUE";; esac; exit "${ENDS:-0}"' });
  for (const [BLUE, GREEN, works] of [['2', '2', true], ['2', '3', true], ['2', '1', false], ['2', '', false], ['', '', false], ['', '1', true]] as const) {
    const { status, said, calls } = run(CLUSTER.swap, { BLUE, GREEN });
    assert.equal(status === 0, works, `${BLUE || 'none'} and ${GREEN || 'none'}: ${said}`);
    assert.equal(calls.filter((call) => call.startsWith('helm ')).length, works ? 1 : 0);
    if (works) assert.match(calls.at(-1) ?? '', /^helm upgrade ameen-front .*--set front\.to=ameen-green$/);
    else assert.match(said, /nothing was changed/);
  }
  const { status, calls } = run(CLUSTER.swap, { BLUE: '2', GREEN: '2', ENDS: '1' });
  assert.ok(status !== 0 && !calls.some((call) => call.startsWith('helm ')), 'a cluster that does not answer');
});

test('each command for the two colours says its namespace, waits, and the one that waits is told to', () => {
  const commands = COLOURS.split('\n').filter((line) => /^\s*(helm|kubectl) /.test(line));
  assert.ok(commands.length >= 7);
  for (const command of commands) assert.match(command, /--namespace ameen .*--wait|--namespace ameen --wait/);
  assert.match(CLUSTER.beside, /--set expose\.kind=tls-elsewhere --set standby=true$/m);
  assert.ok(!CLUSTER.stay.includes('standby'));
  assert.ok(CLUSTER.stay.indexOf('helm upgrade ameen-green') < CLUSTER.stay.indexOf('helm uninstall ameen '), 'somebody has the jobs before the old one goes');
});
