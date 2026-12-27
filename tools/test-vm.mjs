/**
 * Tries the recipe for a machine with systemd: installs a release into a container that runs systemd,
 * with deploy/vm/install.sh, and starts the services. Needs podman or docker and the right to run a
 * privileged container, because systemd itself makes the walls that are tried here.
 * Usage: node tools/test-vm.mjs --image <image> --keys <public keys of its packs>
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { askReader, reachOut } from './lib/image-probes.mjs';

const MACHINE = 'registry.access.redhat.com/ubi10/ubi-init@sha256:95ccefb39c2ca210b20f30da27d6340af6da28f1a23f9c81731351c42c567094';
const { values } = parseArgs({ options: { image: { type: 'string' }, keys: { type: 'string' } } });
const engine = findEngine();
const mark = `ameen-vm-${process.pid}`;
const NODE = '/opt/ameen/node/bin/node';

/** @param {string} script @param {number} [status] */
function shell(script, status = 0) {
  const done = run(engine, ['exec', mark, 'sh', '-c', script]);
  assert.equal(done.status, status, `${script.slice(0, 120)}: ${done.stdout}${done.stderr}`);
  return `${done.stdout}${done.stderr}`;
}
/** A program of Node, run in the machine by whoever `as` names. @param {string} as @param {string} program */
const node = (as, program) => run(engine, ['exec', '--env', 'READER_SOCKET=/run/ameen-reader/reader.sock', mark, ...as.split(' '), NODE, '-e', program]).stdout;

/** @param {string} script */
async function until(script) {
  for (let tries = 0; tries < 120; tries += 1) {
    if (run(engine, ['exec', mark, 'sh', '-c', script]).status === 0) return;
    await sleep(500);
  }
  throw new Error(`never: ${script}\n${run(engine, ['exec', mark, 'journalctl', '--no-pager', '-n', '40']).stdout}`);
}

/** Copies out of the image into the machine as an archive, so that links stay links. @param {string} from @param {string} to */
function carry(from, to) {
  const out = spawnSync(engine, ['cp', `${mark}-image:${from}`, '-'], { maxBuffer: 2 ** 30 });
  assert.equal(out.status, 0, String(out.stderr));
  const into = spawnSync(engine, ['cp', '-', `${mark}:${to}`], { input: out.stdout });
  assert.equal(into.status, 0, String(into.stderr));
}

async function machine() {
  const own = engine === 'podman' ? ['--systemd', 'always'] : ['--cgroupns', 'private', '--tmpfs', '/run', '--tmpfs', '/tmp'];
  for (const args of [['create', '--name', `${mark}-image`, String(values.image)], ['run', '--detach', '--name', mark, '--privileged', ...own, MACHINE]]) {
    const done = run(engine, args);
    assert.equal(done.status, 0, done.stderr);
  }
  await until('systemctl is-system-running | grep -Eq "running|degraded"');
  // As on a machine that was started, and not in a container: else systemd cannot hand over credentials.
  shell('mount --make-rshared / && mkdir -p /root/release');
  carry('/app', '/root/release');
  carry('/nodejs/bin/node', '/root/release');
  assert.equal(run(engine, ['cp', join(repoRoot, 'deploy'), `${mark}:/root/deploy`]).status, 0);
}

const install = () => shell('sh /root/deploy/vm/install.sh /root/release/app /root/release/node');
/** What the start of a service says when a wall is taken away. @param {string} wall */
function without(wall) {
  shell(`mkdir -p /run/systemd/system/ameen-reader.service.d && printf '[Service]\\nRestart=no\\n${wall}\\n' > /run/systemd/system/ameen-reader.service.d/less.conf && systemctl daemon-reload && systemctl restart ameen-reader; sleep 3; ! systemctl is-active ameen-reader`);
  const said = shell('journalctl --no-pager -u ameen-reader -n 6');
  shell('rm -r /run/systemd/system/ameen-reader.service.d && systemctl daemon-reload && systemctl reset-failed ameen-reader; systemctl start ameen-reader');
  return said;
}

/** @type {[name: string, run: () => Promise<void> | void][]} */
const CHECKS = [
  ['it is installed, and installing it again changes neither a secret nor a setting', () => {
    install();
    assert.equal(run(engine, ['cp', String(values.keys), `${mark}:/etc/ameen/pack-keys.json`]).status, 0);
    shell('chmod 0644 /etc/ameen/pack-keys.json');
    const state = 'cat /etc/ameen/secrets/* /etc/ameen/ameen.env | sha256sum; readlink /opt/ameen/current; ls /opt/ameen/releases | wc -l';
    const before = shell(state);
    install();
    assert.equal(shell(state), before);
    shell('systemd-analyze verify /etc/systemd/system/ameen.service /etc/systemd/system/ameen-reader.service /etc/systemd/system/ameen-migrate.service');
  }],
  ['the services start and are ready', async () => {
    shell('systemctl enable --now ameen-reader ameen');
    await until('journalctl --no-pager -u ameen-reader | grep -q reader.started');
    await until(`cd /opt/ameen/current && ${NODE} tools/probe.mjs /readyz`);
    assert.match(shell('journalctl --no-pager -u ameen'), /"server\.started".*"environment":"production"/);
  }],
  ['the reader reaches nothing, reads for the server, and for nobody else', () => {
    const targets = /** @type {[string, string, number][]} */ ([['server', '127.0.0.1', 8080], ['internet', '1.1.1.1', 443]]);
    const found = JSON.parse(node(`nsenter --net=/proc/${shell('systemctl show --value -p MainPID ameen-reader').trim()}/ns/net`, reachOut(targets)));
    assert.deepEqual([found.server, found.internet, found.udp], ['ECONNREFUSED', 'ENETUNREACH', 'ENETUNREACH']);
    assert.equal(JSON.parse(node('runuser -u ameen --', reachOut(targets.slice(0, 1)))).server, 'OPEN');
    assert.match(node('runuser -u ameen --', askReader('# Fees\n\nA copy costs five.')), /A copy costs five/);
    assert.match(node('runuser -u nobody --', askReader('x')), /EACCES/);
  }],
  ['the reader does not start when a wall is taken away', () => {
    assert.match(without('PrivateNetwork=no\\nRestrictAddressFamilies='), /the network is open/);
    assert.match(without('MemoryMax=infinity'), /sets no limit on memory/);
  }],
  ['the secrets are read by the system alone', () => {
    for (const user of ['ameen', 'ameen-reader']) shell(`! runuser -u ${user} -- cat /etc/ameen/secrets/signing-key`);
    shell('! tr "\\0" "\\n" < /proc/$(systemctl show --value -p MainPID ameen)/environ | grep -F "$(cat /etc/ameen/secrets/api-key-pepper)"');
  }],
  ['the server stops in order', () => {
    shell('systemctl stop ameen');
    assert.equal(shell('systemctl show --value -p Result ameen').trim(), 'success');
    assert.match(shell('journalctl --no-pager -u ameen -n 5'), /"server\.stopped","clean":true/);
  }],
];

let failed = 0;
try {
  if (!values.image || !values.keys) throw new Error('--image and --keys are needed');
  await machine();
  for (const [name, check] of CHECKS) {
    await check();
    console.log(`PASS  ${name}`);
  }
} catch (error) {
  failed = 1;
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
} finally {
  run(engine, ['rm', '--force', '--volumes', mark, `${mark}-image`]);
}
console.log(`test:vm: ${failed === 0 ? `all ${CHECKS.length} hold` : 'failed'} (${engine})`);
process.exitCode = failed;
