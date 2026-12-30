/**
 * Tries the recipe for a machine with systemd: installs a release into a container that runs systemd,
 * with deploy/vm/install.sh, and starts the services. Needs podman or docker and the right to run a
 * privileged container, because systemd itself makes the walls that are tried here.
 * Usage: node tools/test-vm.mjs --image <image> --keys <public keys of its packs>
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { askReader, reachOut } from './lib/image-probes.mjs';

const MACHINE = 'registry.access.redhat.com/ubi10/ubi-init@sha256:95ccefb39c2ca210b20f30da27d6340af6da28f1a23f9c81731351c42c567094';
/** The program of the other recipe. */
const CADDY = /image: (\S*caddy\S*)/.exec(readFileSync(join(repoRoot, 'deploy/compose/compose.yaml'), 'utf8'))?.[1] ?? '';
/** The step of the guide that moves the files of the old database away. The directory of the keys of the tenants beside them stays: the restore needs it. */
const AWAY = /sudo (sh -c 'for file in \/var\/lib\/ameen\/ameen\.db [^\n]*done')/.exec(readFileSync(join(repoRoot, 'docs/guides/deploy.md'), 'utf8'))?.[1] ?? 'false';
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

/** Copies out of an image into the machine as an archive, so that links stay links. @param {string} from @param {string} to @param {string} [image] */
function carry(from, to, image = 'image') {
  const out = spawnSync(engine, ['cp', `${mark}-${image}:${from}`, '-'], { maxBuffer: 2 ** 30 });
  assert.equal(out.status, 0, String(out.stderr));
  const into = spawnSync(engine, ['cp', '-', `${mark}:${to}`], { input: out.stdout });
  assert.equal(into.status, 0, String(into.stderr));
}

async function machine() {
  const own = engine === 'podman' ? ['--systemd', 'always'] : ['--cgroupns', 'private', '--tmpfs', '/run', '--tmpfs', '/tmp'];
  for (const args of [['create', '--name', `${mark}-image`, String(values.image)], ['create', '--name', `${mark}-caddy`, CADDY], ['run', '--detach', '--name', mark, '--privileged', ...own, MACHINE]]) {
    const done = run(engine, args);
    assert.equal(done.status, 0, done.stderr);
  }
  await until('systemctl is-system-running | grep -Eq "running|degraded"');
  // As on a machine that was started, and not in a container: else systemd cannot hand over credentials.
  shell('mount --make-rshared / && mkdir -p /root/release');
  carry('/app', '/root/release');
  carry('/nodejs/bin/node', '/root/release');
  carry('/usr/bin/caddy', '/usr/bin', 'caddy');
  assert.equal(run(engine, ['cp', join(repoRoot, 'deploy'), `${mark}:/root/deploy`]).status, 0);
}

const install = (release = '/root/release/app') => shell(`umask 077; sh /root/deploy/vm/install.sh ${release} /root/release/node 2>&1`);
/** The process of a service that runs. Without one there is nothing to look at, and no check may pass on that. @param {string} service */
function pidOf(service) {
  const pid = shell(`systemctl show --value -p MainPID ${service}`).trim();
  assert.match(pid, /^[1-9]\d*$/, `${service} does not run`);
  return pid;
}
/** What a client gets from Caddy: the status and one header. @param {string} path */
const throughCaddy = (path) => node('env NODE_TLS_REJECT_UNAUTHORIZED=0', `fetch('https://localhost${path}').then(({ status, headers }) => console.log(status, headers.get('strict-transport-security')), (error) => console.log(String(error.cause ?? error)))`).trim();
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
    shell('chmod 0600 /etc/ameen/pack-keys.json');
    const state = 'cat /etc/ameen/secrets/* /etc/ameen/ameen.env | sha256sum; readlink /opt/ameen/current; ls /opt/ameen/releases | wc -l';
    const before = shell(state);
    assert.match(install(), /NOBODY MAKES BACKUPS YET/);
    shell("sed -i 's/^STORE=sqlite/STORE=postgres/' /etc/ameen/ameen.env");
    assert.match(install(), /NO BACKUPS CAN BE MADE/);
    shell("sed -i 's/^STORE=postgres/STORE=sqlite/' /etc/ameen/ameen.env");
    assert.equal(shell(state), before);
    shell('systemd-analyze verify /etc/systemd/system/ameen.service /etc/systemd/system/ameen-reader.service /etc/systemd/system/ameen-migrate.service /etc/systemd/system/ameen-backup.service /etc/systemd/system/ameen-backup.timer /etc/systemd/system/ameen-restore@.service');
  }],
  ['the services start and are ready', async () => {
    shell('systemctl enable --now ameen-reader ameen');
    await until('journalctl --no-pager -u ameen-reader | grep -q reader.started');
    await until(`cd /opt/ameen/current && ${NODE} tools/probe.mjs /readyz`);
    assert.match(shell('journalctl --no-pager -u ameen'), /"server\.started".*"environment":"production"/);
  }],
  ['the reader reaches nothing, reads for the server, and for nobody else', () => {
    const targets = /** @type {[string, string, number][]} */ ([['server', '127.0.0.1', 8080], ['internet', '1.1.1.1', 443]]);
    const found = JSON.parse(node(`nsenter --net=/proc/${pidOf('ameen-reader')}/ns/net`, reachOut(targets)));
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
    const surroundings = shell(`tr "\\0" "\\n" < /proc/${pidOf('ameen')}/environ`);
    assert.match(surroundings, /^SIGNING_KEY_REF=file:signing-key$/m);
    assert.ok(!surroundings.includes(shell('cat /etc/ameen/secrets/api-key-pepper').trim()));
  }],
  ['Caddy serves the hosts in front of the server, and keeps health to this machine', async () => {
    // As its own package has them: the program, a user and a service. The rest is the recipe's.
    shell('chmod 0755 /usr/bin/caddy && useradd --system --home-dir /var/lib/caddy --create-home --shell /sbin/nologin caddy && mkdir -p /etc/caddy');
    shell("printf '[Service]\\nType=notify\\nUser=caddy\\nGroup=caddy\\nExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile\\nAmbientCapabilities=CAP_NET_BIND_SERVICE\\nProtectSystem=full\\n' > /etc/systemd/system/caddy.service");
    shell('cd /root && install -D -m 0644 deploy/vm/caddy-ameen.conf /etc/systemd/system/caddy.service.d/ameen.conf && install -m 0644 deploy/caddy/Caddyfile /etc/caddy/Caddyfile');
    shell("sed -i 's/^AMEEN_HOSTS=.*/AMEEN_HOSTS=localhost/' /etc/ameen/caddy.env && systemctl daemon-reload && systemctl restart caddy");
    let said = '';
    for (let tries = 0; tries < 60 && !said.startsWith('200'); tries += 1, await sleep(500)) said = throughCaddy('/openapi.json');
    assert.equal(said, '200 max-age=31536000');
    assert.match(throughCaddy('/readyz'), /^404/);
    // The edge of this recipe, asked by the script of the release with the node of the release. The certificate is Caddy's own here.
    assert.match(shell(`cd /opt/ameen/current && ${NODE} tools/check-edge.mjs localhost --insecure`), /check-edge: OFFERED X25519MLKEM768 at localhost:443/);
  }],
  ['another release takes its place, and the one before can be brought back', async () => {
    const first = shell('readlink /opt/ameen/current').trim();
    shell('cp -R /root/release/app /root/release/next && echo next > /root/release/next/NEXT');
    // Twice, as somebody does who is not sure: the release before stays the one before.
    install('/root/release/next');
    install('/root/release/next');
    assert.equal(shell('readlink /opt/ameen/previous').trim(), first);
    for (const [there, link] of [['test -e', 'current'], ['! test -e', 'previous']]) {
      if (link === 'previous') shell('ln -sfn "$(readlink /opt/ameen/previous)" /opt/ameen/current');
      shell('systemctl restart ameen-reader ameen');
      await until(`cd /opt/ameen/current && ${NODE} tools/probe.mjs /readyz`);
      shell(`${there} /proc/${pidOf('ameen')}/cwd/NEXT`);
    }
  }],
  ['a backup is made while the server runs, by a timer as well, and the machine comes back from it', async () => {
    const [folder, data] = ['/var/backups/ameen', '/var/lib/ameen'];
    shell('systemctl start ameen-backup && systemctl enable --now ameen-backup.timer && systemctl is-active ameen-backup.timer');
    assert.doesNotMatch(install(), /BACKUPS/);
    const name = shell(`ls ${folder}`).trim();
    assert.match(name, /^ameen-\d{8}T\d{9}Z\.backup$/);
    assert.equal(shell(`stat -c '%a %U' ${folder} ${folder}/${name}`), '700 ameen\n600 ameen\n');
    for (const user of ['nobody', 'ameen-reader']) shell(`! runuser -u ${user} -- ls ${folder}`);
    // Nothing of what the server can do reaches the copies.
    shell(`! nsenter --mount=/proc/${pidOf('ameen')}/ns/mnt runuser -u ameen -- ls ${folder}`);
    // Not beside a server that runs, which goes on; and over a database that is there nothing is loaded.
    shell(`! systemctl start ameen-restore@${name}`);
    assert.match(shell(`journalctl --no-pager -u 'ameen-restore@*'`), /the server runs; stop it first/);
    shell('systemctl is-active ameen && systemctl stop ameen');
    shell(`! systemctl start ameen-restore@${name}`);
    assert.match(shell(`journalctl --no-pager -u 'ameen-restore@*'`), /empty place only/);
    const keys = shell(`ls ${data}/ameen.db.keys`);
    shell(`mkdir /var/lib/ameen-before && ${AWAY} && ! ls ${data}/ameen.db ${data}/ameen.db-* 2>/dev/null`);
    assert.equal(shell(`ls ${data}/ameen.db.keys`), keys, 'the keys of the tenants are where they were');
    shell(`systemctl reset-failed; systemctl start ameen-restore@${name}`);
    assert.match(shell(`journalctl --no-pager -u 'ameen-restore@*' -n 5`), /everything up to .* is back/);
    assert.equal(shell(`stat -c '%a %U' ${data}/ameen.db`).trim(), '600 ameen');
    shell('systemctl start ameen');
    await until(`cd /opt/ameen/current && ${NODE} tools/probe.mjs /readyz`);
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
  run(engine, ['rm', '--force', '--volumes', mark, `${mark}-image`, `${mark}-caddy`]);
}
console.log(`test:vm: ${failed === 0 ? `all ${CHECKS.length} hold` : 'failed'} (${engine})`);
process.exitCode = failed;
