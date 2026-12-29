/** The guide for clouds: restoring, removing and carrying secrets into a cluster, run as they are written with stand-ins for the vendors' programs, and what an account must have switched on. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MODULES } from '../lib/tofu.mjs';
import { repoRoot } from './helpers.js';
import { place } from './shell-place.js';

const GUIDE = readFileSync(join(repoRoot, 'docs/guides/clouds.md'), 'utf8').replaceAll('\r\n', '\n');
const TITLES = { gcp: 'Google Cloud', aws: 'AWS', azure: 'Azure', cluster: 'Into a cluster of yours' } as const;
type Cloud = 'gcp' | 'aws' | 'azure';
const CLOUDS: readonly Cloud[] = ['gcp', 'aws', 'azure'];
const PROGRAM = { gcp: 'gcloud', aws: 'aws', azure: 'az' } as const;
const section = (title: string): string => GUIDE.split(/^## /m).find((part) => part.startsWith(`${title}\n`)) ?? '';
const source = (cloud: Cloud): string => readdirSync(join(MODULES, cloud)).filter((name) => name.endsWith('.tf')).map((name) => readFileSync(join(MODULES, cloud, name), 'utf8')).join('\n');
function block(where: keyof typeof TITLES, words: string): string {
  const found = [...section(TITLES[where]).matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map(([, body = '']) => body).filter((body) => body.includes(words));
  assert.equal(found.length, 1, `${where}: ${words}`);
  return found[0] as string;
}

/** A place where every program writes down how it was called; `fails` names the call that goes wrong. */
function recorded(t: TestContext, cloud: Cloud, fails = 'nothing') {
  const at = place(t);
  const text = `echo "$(basename "$0") $*" >> calls\ncase "$*" in *"${fails}"*) exit 1 ;; esac`;
  at.program(PROGRAM[cloud], text);
  at.program('tofu', `${text}\ncase "$*" in "output "*) echo "output-$3" ;; esac`);
  const calls = (): string[] => {
    try {
      return readFileSync(join(at.work, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  return { ...at, calls };
}

const RESTORE = {
  gcp: { words: 'instances clone', first: /^gcloud sql instances clone output-database_instance output-database_instance-2 .*--point-in-time=2026-12-28T02:30:00Z$/, address: 'google_sql_database_instance.this', id: 'projects/demo-project/instances/output-database_instance-2', stop: /^gcloud sql instances patch one --project=demo-project --activation-policy=NEVER$/, stops: 'activation-policy=NEVER' },
  aws: { words: 'restore-db-instance-to-point-in-time', first: /^aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier output-database_instance --target-db-instance-identifier output-database_instance-2 --restore-time 2026-12-28T02:30:00Z --db-subnet-group-name ameen --db-parameter-group-name ameen-postgres17 --vpc-security-group-ids output-database_door .*--no-publicly-accessible --deletion-protection .*--manage-master-user-password$/, address: 'aws_db_instance.this', id: 'output-database_instance-2', stop: /^aws rds stop-db-instance --db-instance-identifier one$/, stops: 'stop-db-instance' },
  azure: { words: 'flexible-server restore', first: /^az postgres flexible-server restore --resource-group ameen --name output-database_instance-2 --source-server output-database_instance --restore-time 2026-12-28T02:30:00Z$/, address: 'azurerm_postgresql_flexible_server.this', id: '/subscriptions/one/resourceGroups/ameen/providers/Microsoft.DBforPostgreSQL/flexibleServers/output-database_instance-2', stop: /^az postgres flexible-server stop --resource-group ameen --name one$/, stops: 'flexible-server stop' },
} as const;
const GIVEN = { PROJECT: 'demo-project', SUBSCRIPTION: 'one', MOMENT: '2026-12-28T02:30:00Z' };

for (const cloud of CLOUDS) {
  const { words, first, address, id, stop, stops } = RESTORE[cloud];
  test(`${cloud}: a restore goes from the database that serves, and the state changes only when the second is there`, (t) => {
    const at = recorded(t, cloud);
    const { status, said } = at.run(block(cloud, words), GIVEN);
    assert.equal(status, 0, said);
    const calls = at.calls().filter((call) => !call.startsWith('tofu output'));
    assert.match(calls[0] ?? '', first);
    assert.deepEqual(calls.slice(-2), [`tofu state rm ${address}`, `tofu import -var=database={instance="output-database_instance-2"} ${address} ${id}`]);
    assert.match(said, /database = \{ instance = "output-database_instance-2" \} {3}and the first one: old=output-database_instance$/m);
    const [type, name] = address.split('.');
    assert.match(source(cloud), new RegExp(`^resource "${type}" "${name}" \\{\\n  (?:name|identifier) +=`, 'm'), 'one that the module has');
    const failed = recorded(t, cloud, words.split(' ').at(-1));
    assert.notEqual(failed.run(block(cloud, words), GIVEN).status, 0);
    assert.ok(!failed.calls().some((call) => call.startsWith('tofu state') || call.startsWith('tofu import')), 'nothing is forgotten for a database that was not made');
  });

  test(`${cloud}: the first database is stopped, and removed by its name before everything goes`, (t) => {
    const at = recorded(t, cloud);
    assert.equal(at.run(block(cloud, stops), { ...GIVEN, old: 'one' }).status, 0);
    assert.match(at.calls().join('\n'), stop);
    assert.notEqual(at.run(block(cloud, stops), GIVEN).status, 0, 'without its name nothing is stopped');
    const text = section(TITLES[cloud]);
    assert.ok(text.indexOf('remove it') < text.indexOf('**Removal:** remove first what a restore left'));
    const away = recorded(t, cloud);
    const remove = { gcp: 'instances delete', aws: 'delete-db-instance', azure: 'flexible-server delete' }[cloud];
    const { status, said } = away.run(block(cloud, remove), { ...GIVEN, old: 'one' });
    assert.equal(status, 0, said);
    const order = { gcp: ['no-deletion-protection', 'instances delete one'], aws: ['start-db-instance', 'wait db-instance-available', 'no-deletion-protection', 'delete-db-instance', 'wait db-instance-deleted'], azure: ['flexible-server delete'] }[cloud];
    assert.deepEqual(away.calls().map((call) => order.findIndex((step) => call.includes(step))), order.map((_, index) => index), away.calls().join('\n'));
  });
}

test('aws: the first database is removed as well when RDS has started it again by itself', (t) => {
  const at = recorded(t, 'aws', 'start-db-instance');
  const { status, said } = at.run(block('aws', 'delete-db-instance'), { old: 'one' });
  assert.equal(status, 0, said);
  assert.match(at.calls().join('\n'), /wait db-instance-available[^]*delete-db-instance[^]*wait db-instance-deleted/);
  const never = recorded(t, 'aws', 'wait db-instance-available');
  assert.notEqual(never.run(block('aws', 'delete-db-instance'), { old: 'one' }).status, 0);
  assert.ok(!never.calls().some((call) => call.includes('delete-db-instance')), 'one that does not come up is not taken for removed');
});

test('a new release: its keys and its image go to the servers in one apply, after the tables', () => {
  const [step = ''] = /^\*\*A new release:\*\*.*$/m.exec(section('The same in all three')) ?? [];
  const at = ['into `schema_image`', 'run `migrate`', '`pack-keys.json` into `config`', 'into `image`, and apply once'].map((words) => step.indexOf(words));
  assert.ok(at.every((place, index) => place > (at[index - 1] ?? -1)), at.join());
});

test('what a new subnet, parameter group and service are called in the guide is what the module calls them', () => {
  const aws = source('aws');
  for (const words of [/resource "aws_db_subnet_group" "this" \{\n  name +=\s+var\.name\n/, /name +=\s+"\$\{var\.name\}-postgres17"/, /resource "aws_ecs_service" "server" \{\n[^}]*\n  name +=\s+each\.key/]) assert.match(aws, words);
  assert.match(section('AWS'), /update-service --cluster ameen --service worker --desired-count/);
});

const API: Readonly<Record<string, string>> = { cloud_run: 'run', sql: 'sqladmin', secret_manager: 'secretmanager', compute: 'compute', service_account: 'iam' };
const PROVIDER: Readonly<Record<string, readonly string[]>> = {
  container_app: ['App', 'ContainerService', 'OperationalInsights'], key_vault: ['KeyVault'], postgresql: ['DBforPostgreSQL'], user_assigned_identity: ['ManagedIdentity'], monitor: ['Insights'],
  private_endpoint: ['Network'], private_dns: ['Network'], virtual_network: ['Network'], subnet: ['Network'], management_lock: [], role_assignment: [], resource_group: [],
};

test('what the account must have switched on is named for every kind of thing that a module makes', () => {
  const kinds = (cloud: Cloud, prefix: string): string[] => [...new Set([...source(cloud).matchAll(new RegExp(`^resource "${prefix}_(\\w+)"`, 'gm'))].map(([, kind = '']) => kind))];
  const enabled = block('gcp', 'gcloud services enable');
  for (const kind of kinds('gcp', 'google')) {
    const api = Object.entries(API).find(([start]) => kind.startsWith(start))?.[1];
    assert.ok(api !== undefined && enabled.includes(` ${api}.googleapis.com`), kind);
  }
  // The address of the database is a Private Service Connect endpoint.
  for (const api of ['servicedirectory', 'dns']) assert.ok(enabled.includes(` ${api}.googleapis.com`), api);
  const [, registered = ''] = /for one in ([\w ]+); do az provider register/.exec(section('Azure')) ?? [];
  for (const kind of kinds('azure', 'azurerm')) {
    const needs = Object.entries(PROVIDER).find(([start]) => kind.startsWith(start))?.[1];
    assert.ok(needs !== undefined && needs.every((name) => registered.split(' ').includes(name)), kind);
  }
});

const URLS = '{"ameen_admin":"postgres://ameen_admin@db.example:5432/postgres?sslmode=verify-full\\u0026sslrootcert=/authority/ca.crt","ameen_owner":"postgres://ameen_owner@db.example:5432/ameen?sslmode=verify-full\\u0026sslrootcert=/authority/ca.crt","ameen_service":"postgres://ameen_service@db.example:5432/ameen?sslmode=verify-full\\u0026sslrootcert=/authority/ca.crt"}';

test('a cluster: the addresses get their passwords, an & stays one, and with a secret missing nothing is made', (t) => {
  const at = place(t);
  mkdirSync(join(at.work, 'secrets'));
  writeFileSync(join(at.work, 'urls'), URLS);
  at.program('tofu', 'cat urls');
  at.program('kubectl', 'echo "$*" >> calls');
  const names = ['admin-password', 'owner-password', 'service-password', 'signing-key', 'wrapping-key', 'api-key-pepper', 'model-key'];
  for (const name of names) writeFileSync(join(at.work, 'secrets', name), `of-${name}\r\n`);
  const carry = block('cluster', 'create secret generic ameen-keys');
  const { status, said } = at.run(carry);
  assert.equal(status, 0, said);
  for (const role of ['service', 'owner']) assert.equal(readFileSync(join(at.work, `secrets/${role}-url`), 'utf8'), `postgres://ameen_${role}:of-${role}-password@db.example:5432/ameen?sslmode=verify-full&sslrootcert=/authority/ca.crt`);
  const calls = readFileSync(join(at.work, 'calls'), 'utf8');
  assert.doesNotMatch(calls, /of-/, 'no value is on a command line');
  const line = block('cluster', 'kind: Job').split('\n').find((one) => one.startsWith('ADMIN_URL=')) ?? '';
  assert.match(at.run(`${line}\necho "[$ADMIN_URL]"`).said, /\[postgres:\/\/ameen_admin@db\.example:5432\/postgres\?sslmode=verify-full&sslrootcert=\/authority\/ca\.crt\]/);
  writeFileSync(join(at.work, 'secrets/model-key'), '');
  writeFileSync(join(at.work, 'calls'), '');
  assert.match(at.run(carry).said, /model-key is missing or empty/);
  assert.equal(readFileSync(join(at.work, 'calls'), 'utf8'), '');
});

test('a cluster after a restore: both objects name the second database, with the passwords that were in them, or the block ends with an error', (t) => {
  const at = place(t);
  at.program('tofu', 'echo second.example');
  const kubectl = (old: string) => at.program('kubectl', `case "$*" in *"get secret"*) printf '%s' '${old}' | base64 ;; *"create secret"*) file=$(echo "$*" | sed 's/.*--from-file=\\([^ ]*\\).*/\\1/'); cat "$file"; echo ;; *replace*) cat >> given ;; esac`);
  kubectl('postgres://ameen:pass-word@first.example:5432/ameen?sslmode=verify-full&x=1');
  const move = block('cluster', 'kubectl replace');
  const { status, said } = at.run(move);
  assert.equal(status, 0, said);
  assert.deepEqual(readFileSync(join(at.work, 'given'), 'utf8').trim().split('\n'), Array(2).fill('postgres://ameen:pass-word@second.example:5432/ameen?sslmode=verify-full&x=1'));
  assert.doesNotMatch(said, /pass-word/);
  kubectl('something else');
  assert.match(at.run(move).said, /ameen-database has no address that could be changed/);
  assert.equal(readFileSync(join(at.work, 'given'), 'utf8').trim().split('\n').length, 2);
  const steps = section(TITLES.gcp) + GUIDE;
  assert.ok(steps.indexOf('Stop the first one') < steps.indexOf('[its addresses](#after-a-restore)'));
});
