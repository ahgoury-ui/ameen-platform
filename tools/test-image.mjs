/**
 * Builds the container image and tries it: who it runs as, what is in it, how it starts and stops, and
 * that the reader of documents has no network. Needs podman or docker.
 * Usage: node tools/test-image.mjs [--image <name>]
 *   --image <name>   tries this one, which was built with PACKS=release, and builds none. Give its key's public half in PACK_KEYS
 */
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { FILTERED, SMALL_PDF, askReader, holdMemory, lookAround, reachOut } from './lib/image-probes.mjs';

const { values } = parseArgs({ options: { image: { type: 'string' } } });
const engine = findEngine();
const mark = `ameen-test-${process.pid}`;
const image = values.image ?? `localhost/${mark}:latest`;
const base = mkdtempSync(join(tmpdir(), 'ameen-image-'));
const NODE = '/nodejs/bin/node';
/** What the recipes give every container of ours. */
const WALLS = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];
const SOCKET = ['--volume', `${mark}:/run/ameen-reader`, '--env', 'READER_SOCKET=/run/ameen-reader/reader.sock'];
// OpenShift gives numbers far above these; an engine without root has none so high.
const READER = ['--user', '65533:0', '--init', '--memory', '1g', '--memory-swap', '1g', '--pids-limit', '128', '--ulimit', 'core=0', ...SOCKET];

/** @param {readonly string[]} args @param {number} [status] */
function engineRun(args, status = 0) {
  const done = run(engine, args);
  assert.equal(done.status, status, `${engine} ${args.slice(0, 3).join(' ')} …: ${done.stdout}${done.stderr}`);
  return `${done.stdout}${done.stderr}`;
}
/** @param {string} name @param {string} program */
const inside = (name, program) => run(engine, ['exec', name, NODE, '-e', program]);

/** @param {string} name @param {string} words */
async function untilSaid(name, words) {
  for (let tries = 0; tries < 300; tries += 1) {
    const { stdout, stderr } = run(engine, ['logs', name]);
    if (`${stdout}${stderr}`.includes(words)) return;
    if (run(engine, ['inspect', '--format', '{{.State.Running}}', name]).stdout.trim() !== 'true') throw new Error(`${name} ended: ${stdout}${stderr}`);
    await sleep(200);
  }
  throw new Error(`${name} never said ${words}`);
}

/** How many filters of system calls the kernel asks for a process in a container. @param {string} name @param {'of the first process' | 'of itself'} whose */
const filtersOf = (name, whose) => Number(/^Seccomp_filters:\s*(\d+)$/m.exec(inside(name, `console.log(require('node:fs').readFileSync('/proc/${whose === 'of itself' ? 'self' : '1'}/status', 'utf8'))`).stdout)?.[1]);

const keyId = () => JSON.parse(readFileSync(values.image ? process.env['PACK_KEYS'] ?? '' : join(base, 'pack-keys.json'), 'utf8')).id;

function build() {
  /** @param {string[]} args */
  const node = (...args) => run(process.execPath, args.map((arg, at) => (at === 0 ? join(repoRoot, 'tools', arg) : arg)));
  const key = node('make-pack-key.mjs', '--private', join(base, 'pack_key'), '--public', join(base, 'pack-keys.json'), '--kid', 'image-test');
  assert.equal(key.status, 0, key.stderr);
  // Podman 5.8 on Windows cannot hand over a secret of a build: it looks for a place for it under a path of the other system.
  const secret = engine === 'podman' && process.platform === 'win32' ? ['--volume', `${base}:/run/secrets:ro`] : ['--secret', `id=pack_key,src=${join(base, 'pack_key')}`];
  engineRun(['build', '--file', join(repoRoot, 'deploy/docker/Dockerfile'), '--build-arg', 'PACKS=release', '--build-arg', `PACK_KEY_ID=${keyId()}`, ...secret, '--tag', image, repoRoot]);
}

/** The files a production server needs, readable for whoever it runs as: this directory is gone after the test. */
function settings() {
  if (values.image) copyFileSync(process.env['PACK_KEYS'] ?? '', join(base, 'pack-keys.json'));
  const own = join(base, 'config');
  mkdirSync(own);
  copyFileSync(join(base, 'pack-keys.json'), join(own, 'pack-keys.json'));
  const signing = run(process.execPath, [join(repoRoot, 'tools/make-signing-key.mjs')]);
  assert.equal(signing.status, 0, signing.stderr);
  writeFileSync(join(own, 'signing-key.json'), signing.stdout);
  const wrapping = run(process.execPath, [join(repoRoot, 'tools/make-wrapping-key.mjs')]);
  assert.equal(wrapping.status, 0, wrapping.stderr);
  writeFileSync(join(own, 'wrapping-key'), wrapping.stdout);
  copyFileSync(join(repoRoot, 'deploy/compose/config/model-routes.example.json'), join(own, 'model-routes.json'));
  chmodSync(base, 0o755);
  return own;
}

let config = '';
/** A production server with a store of its own. @param {string} name @param {string} role */
function serve(name, role) {
  const variables = { ROLE: role, STORE: 'sqlite', STORE_PATH: '/data/ameen.db', TRUSTED_PROXIES: 'none', SECRETS_DIR: '/config', SIGNING_KEY_REF: 'file:signing-key.json', WRAPPING_KEY_REF: 'file:wrapping-key', PACKS_TRUSTED_KEYS: '/config/pack-keys.json', MODEL_PROVIDER: 'own', MODEL_ROUTES: '/config/model-routes.json', MODEL_FIRST_START: 'empty' };
  engineRun(['run', '--detach', '--name', `${mark}-${name}`, '--network', mark, ...WALLS, '--user', '54321:0', '--tmpfs', '/data:rw,mode=1777', '--volume', `${config}:/config:ro`, ...SOCKET, ...Object.entries(variables).flatMap(([key, value]) => ['--env', `${key}=${value}`]), image]);
}
/** The status of an answer, asked for from inside. @param {string} name @param {string} path */
const statusOf = (name, path) => inside(`${mark}-${name}`, `fetch('http://127.0.0.1:8080${path}').then(({ status }) => console.log(status))`).stdout.trim();

/** @type {[name: string, run: () => Promise<void> | void][]} */
const CHECKS = [
  ['it runs as a user without rights, and has no shell', () => {
    const [user, command, key] = engineRun(['inspect', '--type', 'image', '--format', '{{.Config.User}}|{{json .Config.Cmd}}|{{index .Config.Labels "ameen.pack-key"}}', image]).trim().split('|');
    assert.deepEqual([user, command, key], ['65532:0', '["tools/serve.mjs"]', keyId()]);
    for (const shell of ['/bin/sh', '/bin/bash', '/busybox/sh']) assert.notEqual(run(engine, ['run', '--rm', '--entrypoint', shell, image, '-c', 'true']).status, 0, shell);
  }],
  ['any user of group 0 can run it, can write nothing in it, and finds no private key', () => {
    const { user, group, writable, private: keys, files } = JSON.parse(engineRun(['run', '--rm', '--user', '54321:0', '--cap-drop', 'ALL', image, '-e', lookAround]));
    assert.deepEqual([user, group, writable, keys], [54321, 0, [], []]);
    assert.ok(files > 400, String(files));
  }],
  ['without its settings it does not start, and says what is missing', () => {
    assert.match(engineRun(['run', '--rm', ...WALLS, image], 1), /signingKeyRef: is required/);
  }],
  ['the reader does not start with a network, and not without a limit on memory', () => {
    const args = [...WALLS, ...SOCKET, '--user', '65533:0'];
    assert.match(engineRun(['run', '--rm', ...args, '--memory', '1g', '--memory-swap', '1g', image, 'tools/serve-reader.mjs'], 1), /the network is open/);
    const bare = engineRun(['run', '--rm', ...args, '--network', 'none', image, 'tools/serve-reader.mjs'], 1);
    assert.match(bare, /does not start: the system sets no limit on memory/);
  }],
  ['the reader and a production server start beside each other', async () => {
    engineRun(['run', '--detach', '--name', `${mark}-reader`, '--network', 'none', ...WALLS, ...READER, image, 'tools/serve-reader.mjs']);
    await untilSaid(`${mark}-reader`, 'reader.started');
    engineRun(['network', 'create', mark]);
    config = settings();
    serve('server', 'all');
    await untilSaid(`${mark}-server`, '"server.started"');
    engineRun(['exec', `${mark}-server`, NODE, 'tools/probe.mjs', '/readyz']);
    engineRun(['exec', `${mark}-server`, NODE, 'tools/probe.mjs', '/livez']);
  }],
  ['from inside the reader nothing can be reached: not the server beside it, not the host, not the internet, not a name', () => {
    const address = engineRun(['inspect', '--format', `{{(index .NetworkSettings.Networks "${mark}").IPAddress}}`, `${mark}-server`]).trim();
    const gateway = engineRun(['inspect', '--format', `{{(index .NetworkSettings.Networks "${mark}").Gateway}}`, `${mark}-server`]).trim();
    assert.match(address, /^\d+\.\d+\.\d+\.\d+$/);
    const targets = /** @type {[string, string, number][]} */ ([['server', address, 8080], ['host', gateway, 22], ['metadata', '169.254.169.254', 80], ['internet', '1.1.1.1', 443], ['v6', '2606:4700:4700::1111', 443]]);
    const { stdout, stderr } = inside(`${mark}-reader`, reachOut(targets));
    assert.notEqual(stdout, '', stderr);
    const found = JSON.parse(stdout);
    assert.deepEqual(Object.entries(found).filter(([name, code]) => !(name === 'names' ? ['EAI_AGAIN', 'ENOTFOUND'] : ['ENETUNREACH', 'EADDRNOTAVAIL']).includes(code)), [], stdout);
    // The same program where there is a network gets through: it is the wall that stops it, and not the program.
    assert.equal(JSON.parse(inside(`${mark}-server`, reachOut([['server', address, 8080]])).stdout).server, 'OPEN');
  }],
  ['a container that has a network is closed by the filter: the reader starts, reaches nothing, not even the server on the loopback both have, and reads', async () => {
    // As two containers of a pod: one network, a directory with the socket, one user, as OpenShift gives them.
    const socket = ['--volume', `${mark}-pod:/run/pod`, '--env', 'READER_SOCKET=/run/pod/reader.sock'];
    engineRun(['run', '--rm', '--user', '0:0', ...socket, image, '-e', "require('node:fs').chmodSync('/run/pod', 0o777)"]);
    const args = ['--network', `container:${mark}-server`, ...WALLS, '--user', '54321:0', '--memory', '1g', '--memory-swap', '1g', ...socket];
    engineRun(['run', '--detach', '--name', `${mark}-pod`, ...args, '--entrypoint', FILTERED[0] ?? '', image, ...FILTERED.slice(1), 'tools/serve-reader.mjs']);
    await untilSaid(`${mark}-pod`, 'reader.started');
    const targets = /** @type {[string, string, number][]} */ ([['loopback', '127.0.0.1', 8080], ['metadata', '169.254.169.254', 80], ['internet', '1.1.1.1', 443], ['v6', '::1', 8080]]);
    const tried = JSON.parse(engineRun(['exec', `${mark}-pod`, ...FILTERED, '-e', reachOut(targets)]));
    assert.deepEqual(tried, { loopback: 'EAFNOSUPPORT', metadata: 'EAFNOSUPPORT', internet: 'EAFNOSUPPORT', v6: 'EAFNOSUPPORT', udp: 'EAFNOSUPPORT', names: 'EAI_AGAIN' });
    // The same without the filter gets through: it is the filter that stops it. And the process that listens has it.
    assert.equal(JSON.parse(inside(`${mark}-pod`, reachOut(targets.slice(0, 1))).stdout).loopback, 'OPEN');
    assert.equal(filtersOf(`${mark}-pod`, 'of the first process'), filtersOf(`${mark}-pod`, 'of itself') + 1);
    const asked = engineRun(['run', '--rm', ...args, image, '-e', askReader('# Fees\n\nA copy costs eight.')]);
    assert.match(asked, /"closed":true[\s\S]*A copy costs eight/);
  }],
  ['the server has a document read there', () => {
    assert.match(inside(`${mark}-server`, askReader('# Fees\n\nA copy costs five.')).stdout, /"closed":true[\s\S]*"heading":"Fees","text":"A copy costs five\."/);
    assert.match(inside(`${mark}-server`, askReader(SMALL_PDF, 'pdf')).stdout, /A copy costs seven\./, 'with the library for PDF, of which the image has a part');
  }],
  ['what takes too much memory is ended by the system, and the reader reads on', () => {
    assert.equal(inside(`${mark}-reader`, holdMemory).status, 137);
    assert.match(inside(`${mark}-server`, askReader('# Fees\n\nA copy costs six.')).stdout, /A copy costs six/);
  }],
  ['ROLE says what it does: an edge serves requests, a worker its health alone', async () => {
    for (const [role, status] of [['edge', '200'], ['worker', '404']]) {
      serve(role ?? '', role ?? '');
      await untilSaid(`${mark}-${role}`, '"server.started"');
      assert.deepEqual([statusOf(role ?? '', '/readyz'), statusOf(role ?? '', '/openapi.json')], ['200', status], role);
    }
  }],
  ['both stop in order when they are told to', () => {
    for (const name of ['server', 'reader']) {
      engineRun(['stop', '--time', '40', `${mark}-${name}`]);
      assert.equal(engineRun(['inspect', '--format', '{{.State.ExitCode}}', `${mark}-${name}`]).trim(), '0', name);
      assert.match(engineRun(['logs', `${mark}-${name}`]), /"(server|reader)\.stopped"/);
    }
  }],
];

function clean() {
  run(engine, ['rm', '--force', '--volumes', ...['pod', 'server', 'edge', 'worker', 'reader'].map((name) => `${mark}-${name}`)]);
  run(engine, ['network', 'rm', mark]);
  run(engine, ['volume', 'rm', '--force', mark, `${mark}-pod`]);
  if (!values.image) run(engine, ['rmi', '--force', image]);
  rmSync(base, { recursive: true, force: true });
}

let failed = 0;
process.on('SIGINT', () => (clean(), process.exit(130)));
try {
  if (!values.image) build();
  for (const [name, check] of CHECKS) {
    try {
      await check();
      console.log(`PASS  ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL  ${name}\n${error instanceof Error ? error.message : String(error)}`);
    }
  }
} catch (error) {
  failed += 1;
  console.error(`test:image: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  clean();
}
console.log(`test:image: ${failed === 0 ? `all ${CHECKS.length} hold` : `${failed} failed`} (${engine})`);
process.exitCode = failed === 0 ? 0 : 1;
