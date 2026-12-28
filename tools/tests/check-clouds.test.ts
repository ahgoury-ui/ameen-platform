/** Where the modules for clouds cannot be tested, that is said and is no success; and the search for secrets finds each kind. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { secretsIn } from '../lib/cloud-state.mjs';
import { CLOUDS, MODULES, TOFU_IMAGE } from '../lib/tofu.mjs';
import { ROOT } from './server-helpers.js';

const run = (env: Record<string, string>): { readonly status: number | null; readonly said: string } => {
  const kept = Object.fromEntries(['SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'PATH'].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name] as string]])));
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, 'tools/check-clouds.mjs')], { encoding: 'utf8', env: { ...kept, ...env } });
  return { status, said: `${stdout}${stderr}` };
};

test('without OpenTofu nothing is tested, which is said and has an exit code of its own', () => {
  const { status, said } = run({});
  assert.equal(status, 3, said);
  assert.match(said, /^SKIP {2}clouds: nothing was tested, because neither TOFU/m);
  assert.match(run({ CLOUD_TESTS: 'elsewhere' }).said, /because another run has these tests/);
  for (const env of [{ CLOUD_TESTS: 'elsewhere' }, { TOFU: 'tofu' }]) {
    const required = run({ REQUIRE_CLOUD_TOOLS: '1', ...env } as Record<string, string>);
    assert.equal(required.status, 1, required.said);
    assert.match(required.said, /^FAIL {2}clouds: nothing was tested/m);
  }
});

const state = (type: string, values: object, more: object = {}) => ({ values: { root_module: { resources: [{ address: `${type}.one`, type, name: 'one', mode: 'managed', values, ...more }] } } });

test('a secret in a state is found by what makes it, by the name of its field, and by its value; a name of one is none', () => {
  for (const type of ['random_password', 'google_secret_manager_secret_version', 'aws_secretsmanager_secret_version', 'azurerm_key_vault_secret', 'google_sql_user', 'aws_iam_access_key', 'tls_private_key']) assert.equal(secretsIn(state(type, {})).length, 1, type);
  assert.deepEqual(secretsIn(state('aws_db_instance', { password: 'x' })), ['aws_db_instance.one.password has a value']);
  assert.deepEqual(secretsIn(state('one', { deep: [{ client_secret: 'x' }] })), ['one.one.deep.0.client_secret has a value']);
  assert.deepEqual(secretsIn(state('azurerm_container_app', { secret: [{ name: 'signing-key', key_vault_secret_id: '', value: 'x' }, { name: 'model-key', key_vault_secret_id: 'https://ameen.vault.example/secrets/model-key', value: '' }] })), ['azurerm_container_app.one.secret.0.value has a value']);
  assert.deepEqual(secretsIn(state('one', { text: 'postgres://a:PLANTED@b' }), { planted: 'PLANTED' }), ['the planted secret is in it']);
  assert.deepEqual(secretsIn({ values: { outputs: { url: { value: 'PLANTED' } } } }, { planted: 'PLANTED' }), ['the planted secret is in it']);
  assert.equal(secretsIn({ planned_values: { root_module: { child_modules: [{ resources: [{ address: 'module.x.random_password.y', type: 'random_password', mode: 'managed', values: {} }] }] } } }).length, 1);
  assert.equal(secretsIn({ planned_values: {}, prior_state: { values: { root_module: { resources: [{ address: 'data.aws_secretsmanager_secret_version.x', type: 'aws_secretsmanager_secret_version', mode: 'data', values: {} }] } } } }).length, 1);
  assert.deepEqual(secretsIn(state('google_cloud_run_v2_service', { env: [{ value_source: [{ secret_key_ref: [{ secret: 'ameen-signing-key', version: 'latest' }] }] }], password: null, password_wo: null })), []);
});

test('each module has its lock file and its three files of tests, refers to no module of somebody else, and says no secret by a variable', () => {
  assert.deepEqual(readdirSync(MODULES).sort(), [...CLOUDS].sort());
  for (const cloud of CLOUDS) {
    const at = join(MODULES, cloud);
    assert.ok(existsSync(join(at, '.terraform.lock.hcl')), cloud);
    for (const file of ['serverless', 'cluster', 'refused']) assert.ok(existsSync(join(at, `tests/${file}.tftest.hcl`)), `${cloud} ${file}`);
    const source = readdirSync(at).filter((name) => name.endsWith('.tf')).map((name) => readFileSync(join(at, name), 'utf8')).join('\n');
    assert.doesNotMatch(source, /^\s*module "/m);
    for (const [, name] of source.matchAll(/^variable "(.+)"/gm)) assert.doesNotMatch(name ?? '', /password|secret|token|key$/, `${cloud}: ${name}`);
  }
});

test('GitHub has the same version, with its checksum, must test the modules, and does so beside the other jobs', () => {
  const version = /:([\d.]+)@sha256:[0-9a-f]{64}$/.exec(TOFU_IMAGE)?.[1];
  const tools = readFileSync(join(ROOT, 'tools/release/tools.sh'), 'utf8');
  for (const machine of ['amd64', 'arm64']) assert.match(tools, new RegExp(`tofu-${machine}\\) fetch tofu\\.tar\\.gz \\$github/opentofu/opentofu/releases/download/v${version}/tofu_${version}_linux_${machine}\\.tar\\.gz [0-9a-f]{64} ;;`));
  const workflow = readFileSync(join(ROOT, '.github/workflows/verify.yml'), 'utf8');
  const [job = ''] = workflow.slice(workflow.indexOf('\n  clouds:\n') + 1).split(/\n(?= {2}\w+:\n)/);
  assert.doesNotMatch(job, /^\s+(- )?(if|continue-on-error):/m, 'it always runs, and its failure is one');
  assert.doesNotMatch(job, /\|\| true/);
  assert.match(job, /sh tools\/release\/tools\.sh \S+ tofu helm/);
  assert.deepEqual(/^ +cloud: \[(.*)\]$/m.exec(job)?.[1]?.split(', '), [...CLOUDS], 'one machine for each');
  assert.match(job, /CLOUDS: \$\{\{ matrix\.cloud \}\}/);
  assert.match(job, /REQUIRE_CLOUD_TOOLS: "1"/);
  assert.match(workflow.slice(0, workflow.indexOf('\n  browser:\n')), /CLOUD_TESTS: elsewhere/);
});

test('what no stand-in can show: a host can be taken away again, and a vault that was removed does not come back by itself', () => {
  const source = (path: string): string => readFileSync(join(MODULES, path), 'utf8').replaceAll('\r\n', '\n');
  const [certificate = ''] = /^resource "google_compute_managed_ssl_certificate"[\s\S]*?^\}/m.exec(source('gcp/front.tf')) ?? [];
  assert.match(certificate, /create_before_destroy = true/, 'the way in lets go of it before it goes');
  const [rule = ''] = /^resource "aws_lb_listener_rule"[\s\S]*?^\}/m.exec(source('aws/front.tf')) ?? [];
  assert.ok(rule !== '' && !/^ +priority/m.test(rule), 'the rules of the other hosts do not move');
  assert.match(source('azure/versions.tf'), /recover_soft_deleted_key_vaults = false/);
  assert.match(source('azure/network.tf'), /"\$\{var\.name\}-database\.private\.postgres\.database\.azure\.com"/, 'Azure refuses the name of a server');
});
