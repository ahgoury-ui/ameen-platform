/**
 * Brings the recipe for one machine up from a copy of deploy/, as an operator does, and tries it.
 * Usage: node tools/test-compose.mjs --image <image> --keys <public keys of its packs> [--ports <http>,<https>]
 *   COMPOSE  the command, as a JSON list; ["docker","compose"] by default
 */
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { probeEdge } from './check-edge.mjs';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { askReader, reachOut } from './lib/image-probes.mjs';

const { values } = parseArgs({ options: { image: { type: 'string' }, keys: { type: 'string' }, ports: { type: 'string', default: '58080,58443' } } });
const [http = '', https = ''] = values.ports.split(',');
const engine = findEngine();
/** @type {string[]} */
const [command = 'docker', ...given] = JSON.parse(process.env['COMPOSE'] ?? '["docker","compose"]');
const base = mkdtempSync(join(process.env['COMPOSE_TEST_DIR'] ?? tmpdir(), 'ameen-compose-'));
const home = join(base, 'compose');
const project = `ameen-test-${process.pid}`;
const NODE = '/nodejs/bin/node';

/** @param {string[]} args */
function compose(...args) {
  const at = given.map((part) => part.replaceAll('{base}', base).replaceAll('{name}', base.split(/[\\/]/).at(-1) ?? ''));
  const done = run(command, [...at, '--project-name', project, ...args], /** @type {any} */ ({ cwd: home }));
  assert.equal(done.status, 0, `compose ${args.join(' ').slice(0, 60)}: ${done.stdout}${done.stderr}`);
  return `${done.stdout}`;
}
/** What a command says that must fail. @param {string[]} args */
function refusedBy(...args) {
  try {
    compose(...args);
  } catch (error) {
    return String(error);
  }
  throw new Error(`it was not refused: ${args.join(' ')}`);
}
/** How many records the ledger of the platform has, asked of the database itself. */
const records = () => Number(run(engine, ['exec', '--user', 'postgres', container('postgres'), 'psql', '--dbname=ameen', '--tuples-only', '--command', "SELECT count(*) FROM ameen.events WHERE stream = 'trust.ledger'"]).stdout.trim());
/** @param {string} service */
const container = (service) => compose('ps', '--all', '--quiet', service).trim().split('\n').at(-1) ?? '';
/** @param {string} service @param {string} program */
const inside = (service, program) => run(engine, ['exec', container(service), NODE, '-e', program]).stdout;
/** @param {string} service @param {string} format */
const inspect = (service, format) => run(engine, ['inspect', '--format', format, container(service)]).stdout.trim();

/** @param {string} path @returns {Promise<{ status: number, text: string, headers: import('node:http').IncomingHttpHeaders }>} */
const ask = (path) => new Promise((resolve, reject) => {
  // The certificate is Caddy's own: nobody signs one for this machine.
  const sent = request({ host: '127.0.0.1', port: Number(https), path, servername: 'localhost', headers: { host: 'localhost' }, rejectUnauthorized: false, timeout: 30_000 }, (answer) => {
    let text = '';
    answer.on('data', (part) => (text += part)).on('end', () => resolve({ status: answer.statusCode ?? 0, text, headers: answer.headers }));
  });
  sent.on('error', reject).on('timeout', () => sent.destroy(new Error('no answer'))).end();
});

/** @param {string} path @param {number} status */
async function untilAnswered(path, status) {
  let last = '';
  for (const deadline = Date.now() + 5 * 60_000; Date.now() < deadline; await sleep(1000)) {
    const answer = await ask(path).catch((error) => (last = String(error), undefined));
    if (answer?.status === status) return answer;
    if (answer) last = String(answer.status);
  }
  throw new Error(`${path} never gave ${status}, last ${last}\n${compose('logs', '--tail', '30')}`);
}

function prepare() {
  const done = run('sh', [join(home, 'prepare.sh').replaceAll('\\', '/')], /** @type {any} */ ({ env: { ...process.env, ENGINE: engine, AMEEN_IMAGE: values.image } }));
  assert.equal(done.status, 0, `${done.stdout}${done.stderr}`);
  return `${done.stdout}${done.stderr}`;
}
const secrets = () => readdirSync(join(home, 'secrets')).sort().map((name) => [name, readFileSync(join(home, 'secrets', name), 'utf8')]);

/** @type {[name: string, run: () => Promise<void> | void][]} */
const CHECKS = [
  ['the secrets are made once, are different, and are reached by nobody else', () => {
    writeFileSync(join(home, '.env'), `AMEEN_IMAGE=${values.image}\nAMEEN_HOSTS=localhost\nMODEL_PROVIDER=own\nMODEL_FIRST_START=empty\nHTTP_PORT=${http}\nHTTPS_PORT=${https}\n`);
    prepare();
    writeFileSync(join(home, 'secrets/model-key'), 'none', { mode: 0o444 });
    // As somebody has them whose umask is 077: the next run makes them readable for the users in the containers.
    writeFileSync(join(home, 'config/pack-keys.json'), readFileSync(values.keys ?? ''), { mode: 0o600 });
    chmodSync(join(base, 'caddy/Caddyfile'), 0o600);
    chmodSync(join(home, 'config'), 0o700);
    const made = secrets();
    // Six made at random, three addresses of the database built from them, the signing key, the key the keys of the tenants are sealed under, and the key of the model that was put there above.
    assert.deepEqual(made.map(([name]) => name), ['api-key-pepper', 'backup-key', 'backup-password', 'backup-url', 'model-key', 'owner-password', 'owner-url', 'postgres-password', 'service-password', 'service-url', 'signing-key', 'wrapping-key']);
    assert.equal(new Set(made.map(([, value]) => value)).size, 12);
    prepare();
    assert.deepEqual(secrets(), made);
    assert.equal(readFileSync(join(home, '.env'), 'utf8').match(/^BACKUP_USER=\d+:0$/gm)?.length, 1);
    if (process.platform !== 'win32') for (const own of ['secrets', 'backups']) assert.equal(statSync(join(home, own)).mode & 0o777, 0o700, own);
  }],
  ['it comes up: the schema is made by its owner, and the server is served behind Caddy', async () => {
    compose('up', '--detach');
    const { headers } = await untilAnswered('/openapi.json', 200);
    assert.match(String(headers['strict-transport-security']), /max-age/);
    assert.equal((await ask('/readyz')).status, 404, 'health is not for the world');
    assert.equal(inspect('migrate', '{{.State.ExitCode}}'), '0');
    assert.match(compose('logs', 'server'), /"server\.started".*"environment":"production","store":"postgres"/);
  }],
  ['its edge agrees keys with the hybrid group, and the script takes no certificate it cannot check for an answer', async () => {
    const edge = { host: '127.0.0.1', port: Number(https), servername: 'localhost' };
    // The certificate is Caddy's own here, so the script is told to ask whoever answers.
    const asked = await probeEdge({ ...edge, insecure: true });
    assert.deepEqual([asked.verdict, asked.protocol], ['offered', 'TLSv1.3'], asked.detail);
    assert.equal((await probeEdge(edge)).exit, 2, 'without that word it gives no verdict');
  }],
  ['no container holds a secret in its surroundings', () => {
    const values = secrets().map(([, value]) => String(value)).filter((value) => value.length > 20);
    for (const service of ['postgres', 'migrate', 'reader', 'server', 'caddy']) {
      const said = inspect(service, '{{json .Config}}');
      assert.ok(said.length > 100, service);
      assert.ok(!values.some((value) => said.includes(value)), service);
    }
  }],
  ['every container has the walls: what it does not need is taken away, and its log is limited', () => {
    const engineSays = inspect('postgres', '{{.HostConfig.ReadonlyRootfs}} {{json .HostConfig.SecurityOpt}}');
    assert.match(engineSays, /^true .*no-new-privileges/);
    for (const service of ['postgres', 'migrate', 'reader', 'server', 'caddy']) assert.equal(inspect(service, '{{.HostConfig.ReadonlyRootfs}}'), 'true', service);
    const main = run(engine, ['exec', container('postgres'), 'sh', '-c', 'grep -E "^(Uid|CapEff|NoNewPrivs)" /proc/1/status | tr -s "\\t\\n" " "']).stdout;
    assert.match(main, /^Uid: 999 .*CapEff: 0+ NoNewPrivs: 1/, 'the database itself runs as its own user with no right left');
  }],
  ['the reader reaches nothing, is limited, and reads for the server', () => {
    const address = inspect('postgres', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
    const targets = /** @type {[string, string, number][]} */ ([['database', address, 5432], ['internet', '1.1.1.1', 443], ['metadata', '169.254.169.254', 80]]);
    const found = JSON.parse(inside('reader', reachOut(targets)));
    assert.deepEqual([found.database, found.internet, found.metadata, found.udp], ['ENETUNREACH', 'ENETUNREACH', 'ENETUNREACH', 'ENETUNREACH']);
    assert.equal(JSON.parse(inside('server', reachOut(targets.slice(0, 1)))).database, 'OPEN', 'the same program gets through where there is a network');
    assert.equal(inspect('reader', '{{.HostConfig.Memory}} {{.Config.User}}'), `${2560 * 1024 * 1024} 65533:0`);
    assert.match(inside('server', askReader('# Fees\n\nA copy costs five.')), /A copy costs five/);
  }],
  ['the server and the database can be started again, and the schema then has nothing to do', async () => {
    const before = records();
    compose('stop', 'server');
    assert.equal(inspect('server', '{{.State.ExitCode}}'), '0');
    compose('stop', 'postgres');
    assert.equal(inspect('postgres', '{{.State.ExitCode}}'), '0', 'the database ended in order');
    compose('up', '--detach');
    await untilAnswered('/openapi.json', 200);
    assert.match(compose('logs', 'migrate'), /nothing to do/);
    assert.ok(records() >= before, 'what was there is there');
  }],
  ['with a collector and its credential the server is told of both, and serves although nobody answers there', async () => {
    writeFileSync(join(home, 'secrets/collector-headers'), 'x-collector-key=made-up', { mode: 0o444 });
    const env = readFileSync(join(home, '.env'), 'utf8');
    writeFileSync(join(home, '.env'), `${env}TELEMETRY_ENDPOINT=https://collector.invalid\n`);
    const files = ['compose.yaml', 'compose.collector.yaml', 'compose.collector-headers.yaml'].flatMap((name) => ['--file', name]);
    compose(...files, 'up', '--detach', 'server');
    await untilAnswered('/openapi.json', 200);
    const said = inspect('server', '{{json .Config}}');
    for (const told of ['TELEMETRY_EXPORTER=otlp', 'TELEMETRY_ENDPOINT=https://collector.invalid', 'TELEMETRY_HEADERS_REF=file:collector-headers']) assert.ok(said.includes(told), told);
    assert.ok(!said.includes('made-up'), 'the credential is a file');
    let log = '';
    for (const deadline = Date.now() + 60_000; Date.now() < deadline && !log.includes('telemetry.export.failing'); await sleep(1000)) log = compose('logs', 'server');
    assert.match(log, /telemetry\.export\.failing/);
    writeFileSync(join(home, '.env'), env);
    compose('up', '--detach', 'server');
    await untilAnswered('/openapi.json', 200);
  }],
  ['a backup is made while the server serves, and the machine comes back from it after its database is gone', async () => {
    // As on a machine from before there were backups: without the role. The guide says what to do, and that is what is run.
    run(engine, ['exec', '--user', 'postgres', container('postgres'), 'psql', '--dbname=ameen', '--command', 'REVOKE ALL ON DATABASE ameen FROM ameen_backup', '--command', 'DROP ROLE ameen_backup']);
    refusedBy('run', '--rm', 'backup');
    const added = /postgres psql (--set=.*) <<'SQL'\n([^]*?)\nSQL\n/.exec(readFileSync(join(repoRoot, 'docs/guides/deploy.md'), 'utf8'));
    const role = run(engine, ['exec', '--interactive', '--user', 'postgres', container('postgres'), 'psql', ...String(added?.[1]).split(' ')], /** @type {any} */ ({ input: `${added?.[2]}\n` }));
    assert.equal(role.status, 0, role.stderr);
    const said = compose('run', '--rm', 'backup');
    const name = /\/backups\/(\S+\.backup) holds everything/.exec(said)?.[1] ?? '';
    assert.deepEqual(readdirSync(join(home, 'backups')), [name], said);
    if (process.platform !== 'win32') assert.equal(statSync(join(home, 'backups', name)).mode & 0o777, 0o600);
    const before = records();
    // While there is a database, nothing is loaded over it.
    assert.match(refusedBy('run', '--rm', 'restore', `/backups/${name}`), /empty place only/);
    compose('down', '--timeout', '60');
    // The old data stay until the new ones are there, as in the guide.
    const postgres = compose('config', '--images', 'postgres').trim().split('\n').at(-1) ?? '';
    const copy = (/** @type {string} */ from, /** @type {string} */ to, /** @type {string} */ then) => assert.equal(run(engine, ['run', '--rm', '--volume', `${project}_${from}:/from:ro`, '--volume', `${project}_${to}:/to`, '--entrypoint', 'sh', postgres, '-c', `cp -a /from/. /to/ && ${then}`]).status, 0);
    const whole = () => run(engine, ['run', '--rm', '--volume', `${project}_postgres_before:/from:ro`, '--entrypoint', 'ls', postgres, '/from/copy-is-whole']).status;
    assert.notEqual(whole(), 0, 'nothing was copied yet');
    copy('postgres', 'postgres_before', 'sync && touch /to/copy-is-whole');
    assert.equal(whole(), 0);
    assert.equal(run(engine, ['volume', 'rm', `${project}_postgres`]).status, 0);
    compose('up', '--detach', 'postgres');
    assert.match(compose('run', '--rm', 'restore', `/backups/${name}`), /everything up to .* is back/);
    // The restore itself is on record, after everything that was there.
    assert.equal(records(), before + 1);
    compose('up', '--detach');
    await untilAnswered('/openapi.json', 200);
    // And the way back to the old ones, which know of no restore.
    compose('down', '--timeout', '60');
    assert.equal(run(engine, ['volume', 'rm', `${project}_postgres`]).status, 0);
    copy('postgres_before', 'postgres', 'rm /to/copy-is-whole');
    compose('up', '--detach');
    await untilAnswered('/openapi.json', 200);
    assert.ok(records() >= before);
  }],
];

let failed = 0;
try {
  if (!values.image || !values.keys) throw new Error('--image and --keys are needed');
  cpSync(join(repoRoot, 'deploy/compose'), home, { recursive: true, filter: (path) => !/[\\/]compose[\\/](?:secrets|models|\.env$)/.test(path) });
  cpSync(join(repoRoot, 'deploy/caddy'), join(base, 'caddy'), { recursive: true });
  for (const [name, check] of CHECKS) {
    await check();
    console.log(`PASS  ${name}`);
  }
} catch (error) {
  failed = 1;
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try {
    compose('down', '--volumes', '--timeout', '30');
    for (const name of ['postgres', 'postgres_before']) run(engine, ['volume', 'rm', '--force', `${project}_${name}`]);
  } catch (error) {
    failed = 1;
    console.error(`FAIL  it is taken down again: ${String(error)}`);
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`test:compose: ${failed === 0 ? `all ${CHECKS.length} hold` : 'failed'} (${engine})`);
process.exitCode = failed;
