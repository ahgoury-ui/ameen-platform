/** The recipes under deploy/ say what this server accepts, and keep the walls they promise. That they work is tried by tools/test-image.mjs, test-compose.mjs and test-vm.mjs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { configFromEnv, loadConfig } from '@ameen/kernel';
import { loadGatewayConfig } from '@ameen/model-gateway';
import { checkConfig, checkRoutes } from '../src/preflight.js';
import { parseOperatorSettings } from '../src/settings.js';

const DEPLOY = join(import.meta.dirname, '../../../deploy');
const read = (path: string): string => readFileSync(join(DEPLOY, path), 'utf8');
const compose = read('compose/compose.yaml');
/** The lines of one service, without what is only said to people. */
const service = (name: string): string => (new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(compose)?.[1] ?? '').replace(/^ *#.*\n/gm, '');
const unit = (name: string): string[] => read(`vm/${name}.service`).split('\n').filter((line) => /^\w+=/.test(line));
const routes = loadGatewayConfig(JSON.parse(read('compose/config/model-routes.example.json')), { secretSchemes: ['env', 'file'] });

/** What a server is told by a recipe, checked as it checks itself at its start. */
function accepts(environment: Readonly<Record<string, string>>): ReturnType<typeof loadConfig> {
  const known = loadConfig(configFromEnv(environment));
  checkConfig(known);
  checkRoutes(known, routes);
  return known;
}

test('every image of the recipes is named by its digest', () => {
  const named = [...read('docker/Dockerfile').matchAll(/^FROM (\S+)/gm), ...compose.matchAll(/^ +image: (\S+)/gm)].map(([, image]) => image as string).filter((image) => !image.startsWith('${AMEEN_IMAGE'));
  assert.equal(named.length, 4);
  for (const image of named) assert.match(image, /@sha256:[0-9a-f]{64}$/);
});

test('Compose: the server is told what it accepts in production, and says no secret where others can read it', () => {
  const environment = Object.fromEntries([...service('server').matchAll(/^ {6}([A-Z_]+): (.+)$/gm)].map(([, name = '', value = '']) => [name, value.replace(/^"|"$/g, '').replace(/^\$\{MODEL_PROVIDER.*$/, 'own').replace(/^\$\{\w+:-(.*)\}$/, '$1')]));
  const { store, server, environment: kind } = accepts({ ...environment, APP_ENV: 'production' });
  assert.deepEqual([kind, store.kind, store.urlRef, server.trustedProxies], ['production', 'postgres', 'file:service-url', ['172.30.41.2']]);
  assert.match(service('caddy'), /ipv4_address: 172\.30\.41\.2/, 'the proxy the server trusts is the one in front');
  assert.ok(Number(/stop_grace_period: (\d+)s/.exec(service('server'))?.[1]) * 1000 >= server.shutdownGraceMs + 20_000);
  assert.doesNotMatch(compose, /postgres:\/\/|PASSWORD: |KEY: /);
});

test('Compose: the reader has no network, no secret and no swap, and another user than the server', () => {
  const reader = service('reader');
  assert.match(reader, /network_mode: none/);
  assert.doesNotMatch(reader, /secrets|networks|ports|config/);
  assert.equal(/ mem_limit: (.*)/.exec(reader)?.[1], /memswap_limit: (.*)/.exec(reader)?.[1]);
  for (const wall of ['init: true', 'user: "65533:0"', 'pids_limit', 'core: 0', '<<: \\*walls']) assert.match(reader, new RegExp(wall));
  assert.match(service('server'), /user: "65532:0"/);
  assert.match(compose, /^ {2}data: \{ internal: true \}/m);
});

test('Compose: every service has the walls, a limit on its log, and no right that is not named', () => {
  for (const name of ['postgres', 'migrate', 'backup', 'restore', 'reader', 'server', 'caddy']) assert.match(service(name), /<<: \*walls/, name);
  for (const wall of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'max-size: 20m']) assert.ok(compose.slice(0, compose.indexOf('services:')).includes(wall), wall);
  assert.deepEqual([...compose.matchAll(/^ +cap_add: \[(.*)\]/gm)].map(([, named]) => named), ['CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID', 'NET_BIND_SERVICE']);
});

test('backups: made with a role that writes nothing, encrypted with a key the server is not given, and started by nobody but the operator', () => {
  const [backup, restore] = [service('backup'), service('restore')];
  assert.match(backup, /secrets: \[backup-url, backup-key\]/);
  assert.match(restore, /secrets: \[service-url, owner-url, backup-key, signing-key, wrapping-key\]/);
  assert.match(restore, /\.\/backups:\/backups:ro/);
  for (const [name, said] of Object.entries({ backup, restore })) assert.match(said, new RegExp(`profiles: \\[${name}\\]`));
  assert.doesNotMatch(service('server'), /backup/);
  assert.match(read('compose/postgres/10-roles.sh'), /CREATE ROLE ameen_backup LOGIN NOSUPERUSER BYPASSRLS PASSWORD :'backup_password' IN ROLE pg_read_all_data;/);
  const [server, made, loaded] = [unit('ameen'), unit('ameen-backup'), unit('ameen-restore@')];
  assert.ok(server.includes('InaccessiblePaths=-/var/backups/ameen') && !server.some((line) => line.includes('backup-key')));
  assert.ok(unit('ameen-reader').some((line) => /^InaccessiblePaths=.*-\/var\/backups$/.test(line)));
  assert.ok(!made.some((line) => /signing-key|owner-url|service-url/.test(line)));
  for (const one of [made, loaded]) for (const wall of ['User=ameen', 'UMask=0077', 'ProtectSystem=strict', 'NoNewPrivileges=yes', 'CapabilityBoundingSet=', 'LimitCORE=0']) assert.ok(one.includes(wall), wall);
  assert.ok(!loaded.some((line) => line.startsWith('ReadWritePaths')), 'a restore cannot change the copy it reads');
  // Refused, and not stopped: a restore that is tried on a machine in use must not take it out of service.
  assert.ok(loaded.some((line) => /^ExecStartPre=\+.*systemctl is-active ameen\.service.*inactive\|failed/.test(line)) && !loaded.some((line) => line.startsWith('Conflicts=')));
  assert.match(read('vm/ameen-backup.timer'), /^Persistent=yes$/m);
});

test('systemd: the same, with the walls of the service manager', () => {
  const [server, reader] = [unit('ameen'), unit('ameen-reader')];
  for (const wall of ['PrivateNetwork=yes', 'RestrictAddressFamilies=AF_UNIX', 'MemorySwapMax=0', 'LimitCORE=0', 'User=ameen-reader', 'RuntimeDirectoryMode=0750']) assert.ok(reader.includes(wall), wall);
  assert.ok(reader.some((line) => /^MemoryMax=\d+M$/.test(line)));
  assert.ok(!reader.some((line) => line.startsWith('LoadCredential')));
  assert.ok(server.includes('User=ameen') && !server.some((line) => /^PrivateNetwork/.test(line)));
  const said = Object.fromEntries([...read('vm/ameen.env.example').split('\n'), ...server.filter((line) => line.startsWith('Environment=')).flatMap((line) => line.slice(12).replaceAll('%d', '/run/credentials/ameen').split(' '))].filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const { store, server: told } = accepts(said);
  assert.deepEqual([store.kind, told.host, told.readerSocket], ['sqlite', '127.0.0.1', '/run/ameen-reader/reader.sock']);
  assert.ok(reader.join('\n').includes(`READER_SOCKET=${told.readerSocket}`));
});

test('the settings that come with the recipes are accepted, and those of an operator are not under version control', () => {
  const settings = parseOperatorSettings(read('compose/config/settings.example.json'), ['env', 'file'], true);
  assert.deepEqual([settings.apiKeyPeppers, settings.knowledge.addresses], [['file:api-key-pepper'], true]);
  const ignored = readFileSync(join(DEPLOY, '../.gitignore'), 'utf8').split('\n');
  for (const line of ['deploy/compose/secrets/', 'deploy/compose/config/*.json', '.env']) assert.ok(ignored.includes(line), 'what an operator writes beside the recipe is not under version control');
});
