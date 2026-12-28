/** What the guide says of a release: the commands are there, fit what the workflow makes, and end at the first thing that does not hold. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { COLOURS, STEPS as CLUSTER } from '../cluster/guide.js';
import { upgradeStep } from '../release/deploy.mjs';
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
  // A registry of the customer: the same digests, under the name that is said.
  const own = run(`${NAMES}own=mine.example/team/ameen\n${STEPS.check}`, { WRONG: 'nothing' });
  assert.equal(own.status, 0, own.said);
  assert.deepEqual(own.calls.slice(1).map((call) => call.split(' ').at(-1)), [...Array.from({ length: 3 }, () => digest('x').replace('registry.example/x', 'mine.example/team/ameen')), digest('x').replace('registry.example/x', 'mine.example/team/ameen/ameen')]);
  writeFileSync(join(work, 'IMAGE'), `${digest('another')}\n`);
  const changed = run(`${NAMES}${STEPS.check}`, { WRONG: 'nothing' });
  assert.ok(changed.status !== 0 && !changed.said.includes('is whole'), changed.said);
  assert.equal(changed.calls.length, 1, 'nothing is asked about an image that a changed file names');
});

/** A colour is a line in `pods`: its name, the pods it is to have, and how many of them are ready. */
const CLUSTER_OF_TWO = {
  helm: '',
  kubectl: `[ -z "$DEAD" ] || exit 1
name=$(printf %s "$*" | sed -n 's#.*deployment/\\([a-z-]*\\)-server.*#\\1#p')
case "$*" in
  *readyReplicas*) awk -v n="$name" '$1 == n { printf "%s", $3 }' pods ;;
  *spec.replicas*) awk -v n="$name" '$1 == n { printf "%s", $2 }' pods ;;
  *" scale "*) all="$*"; to=\${all##*--replicas=}; awk -v n="$name" -v to="$to" -v ready="\${STUCK:-$to}" '$1 == n { $2 = to; $3 = ready } { print }' pods > next && mv next pods ;;
  *" rollout status "*) [ -z "$STUCK" ] ;;
esac`,
};
test('the switch gives the other colour as many pods as serve now, and changes nothing when they do not get ready', (t) => {
  const { run, work } = place(t, CLUSTER_OF_TWO);
  const swap = (blue: string, green: string, env: Record<string, string> = {}, step = CLUSTER.swap) => {
    writeFileSync(join(work, 'pods'), `ameen ${blue}\nameen-green ${green}\n`);
    const { status, said, calls } = run(step, env);
    return { status, said, scaled: calls.filter((call) => call.includes(' scale ')).map((call) => call.replace('kubectl --namespace ameen ', '')), led: calls.filter((call) => call.startsWith('helm ')) };
  };
  // Spec and ready pods of each, what is asked for, and whether everybody goes there.
  for (const [blue, green, scaled, works] of [['2 2', '2 2', [], true], ['2 2', '3 3', [], true], ['5 5', '2 2', ['scale deployment/ameen-green-server --replicas=5'], true], ['2 2', '1 1', ['scale deployment/ameen-green-server --replicas=2'], true], ['0 ', '1 1', [], true], ['2 2', '5 1', [], false], ['0 ', '0 ', ['scale deployment/ameen-green-server --replicas=1'], true]] as const) {
    const done = swap(blue, green);
    assert.equal(done.status === 0, works, `${blue} and ${green}: ${done.said}`);
    assert.deepEqual(done.scaled, scaled, `${blue} and ${green}`);
    assert.equal(done.led.length, works ? 1 : 0);
    if (works) assert.match(done.led[0] ?? '', /^helm upgrade ameen-front .*--set front\.to=ameen-green$/);
    else assert.match(done.said, /nothing was changed/);
  }
  assert.ok(swap('5 5', '2 2', { STUCK: '2' }).led.length === 0, 'pods that do not start');
  assert.ok(swap('2 2', '2 2', { DEAD: '1' }).led.length === 0, 'a cluster that does not answer');
  const back = swap('5 5', '2 2', {}, CLUSTER.swap.replace('from=ameen\n  to=ameen-green', 'from=ameen-green\n  to=ameen'));
  assert.ok(back.status === 0 && back.scaled.length === 0 && /front\.to=ameen$/.test(back.led[0] ?? ''), 'the one that was left has its pods still: the way back waits for nothing');
});

test('each command for the two colours says its namespace, waits, and the one that waits is told to', () => {
  const commands = COLOURS.split('\n').filter((line) => /^\s*(helm|kubectl) /.test(line));
  assert.ok(commands.length >= 9);
  for (const command of commands) assert.match(command, /--namespace ameen/);
  // The way back in a hurry waits for nothing, and says so.
  for (const command of commands.filter((one) => one.includes('helm ') && !CLUSTER.back.includes(one))) assert.match(command, /--wait/);
  assert.match(CLUSTER.beside, /--set standby=true$/m);
  assert.ok(!COLOURS.includes('expose.kind=tls-elsewhere'), 'what holds for good is in the values, and not in one command');
  // What must not bring another release says so, and what follows it does not happen when it was refused.
  for (const step of [CLUSTER.front, CLUSTER.stay]) assert.match(step, /^ *helm upgrade \S+ .*--set sameRelease=true(?: &&)?\n *helm /m);
  assert.ok(!CLUSTER.stay.includes('standby'));
  assert.ok(CLUSTER.stay.indexOf('helm upgrade ameen-green') < CLUSTER.stay.indexOf('helm uninstall ameen '), 'somebody has the jobs before the old one goes');
});

/** `kubectl` says where the front leads; `REFUSES` is a Helm that upgrades nothing. */
const FRONTED = { helm: 'case "$1" in upgrade) [ -z "$REFUSES" ] ;; esac', kubectl: '[ -z "$DEAD" ] || exit 1; case "$*" in *service*) printf %s "$LEADS" ;; *) [ -z "$GONE" ] || exit 1 ;; esac' };
test('no colour is removed to which the front leads, or when nobody says where it leads', (t) => {
  const { run } = place(t, FRONTED);
  const did = (step: string, env: Record<string, string>) => {
    const { status, said, calls } = run(step, env);
    return { status, said, helm: calls.filter((call) => call.startsWith('helm ')).map((call) => call.split(' ').slice(0, 3).join(' ')) };
  };
  assert.deepEqual(did(CLUSTER.stay, { LEADS: 'ameen-green' }).helm, ['helm upgrade ameen-green', 'helm uninstall ameen']);
  assert.deepEqual(did(CLUSTER.stay, { LEADS: 'ameen-green', REFUSES: '1' }).helm, ['helm upgrade ameen-green'], 'refused in the directory of the old one');
  assert.deepEqual(did(CLUSTER.remove, { LEADS: 'ameen' }).helm, ['helm uninstall ameen-green']);
  for (const [step, env] of [[CLUSTER.stay, { LEADS: 'ameen' }], [CLUSTER.stay, { LEADS: '' }], [CLUSTER.stay, { DEAD: '1' }], [CLUSTER.remove, { LEADS: 'ameen-green' }], [CLUSTER.remove, { LEADS: '' }], [CLUSTER.remove, { DEAD: '1' }]] as const) {
    const { status, helm } = did(step, env);
    assert.ok(status !== 0 && helm.length === 0, `${JSON.stringify(env)}: ${helm.join()}`);
  }
});

test('the way back in a hurry leads to nobody who is gone, and the front is brought along to where it leads', (t) => {
  const { run } = place(t, FRONTED);
  assert.equal(run(CLUSTER.back).calls.filter((call) => /^helm .*front\.to=ameen$/.test(call)).length, 1);
  assert.equal(run(CLUSTER.back, { GONE: '1' }).calls.filter((call) => call.startsWith('helm ')).length, 0);
  assert.match(run(CLUSTER.along, { LEADS: 'ameen-green' }).calls.at(-1) ?? '', /^helm upgrade ameen-front .*--set front\.to=ameen-green$/);
  assert.equal(run(CLUSTER.along, { DEAD: '1' }).calls.filter((call) => call.startsWith('helm ')).length, 0);
  // As deploy.mjs runs them: what fails ends the job, and is not left out.
  for (const env of [{ DEAD: '1' }, { LEADS: 'ameen-green', REFUSES: '1' }]) {
    const { status, calls } = run(`set -e\n${upgradeStep(true)}`, { serves: 'ameen-green', ...env });
    assert.ok(status !== 0 && !calls.some((call) => call.startsWith('helm upgrade ameen-green')), calls.join('\n'));
  }
  assert.equal(run(`set -e\n${upgradeStep(true)}`, { serves: 'ameen-green', LEADS: 'ameen-green' }).status, 0);
});
