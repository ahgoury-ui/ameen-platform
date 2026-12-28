/** The modules of deploy/terraform, with stand-ins for the providers. What each makes is said in its own tests/*.tftest.hcl; here is what those cannot do. */
import assert from 'node:assert/strict';
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { secretsIn } from '../lib/cloud-state.mjs';
import { repoRoot } from '../lib/files.mjs';
import { openChart } from '../lib/helm.mjs';
import { CLOUDS, MODULES, openModule } from '../lib/tofu.mjs';
import { BREACHES, type Breaches } from './breaches.js';

const PLANTED = 'PLANTED-SECRET-VALUE';
/** Of each cloud: what carries the files of the operator, and a way by which a secret would come in, had somebody written it. */
const OF = {
  gcp: { written: 'google_secret_manager_secret_version.config', kind: 'google_secret_manager_secret_version', reads: 'data "google_secret_manager_secret_version" "planted" {\n  secret = "ameen-signing-key"\n}\n', mock: 'mock_data "google_secret_manager_secret_version" {\n    defaults = { secret_data = "PLANTED-SECRET-VALUE" }\n  }', value: 'data.google_secret_manager_secret_version.planted.secret_data' },
  aws: { written: undefined, kind: 'aws_secretsmanager_secret_version', reads: 'data "aws_secretsmanager_secret_version" "planted" {\n  secret_id = "ameen-signing-key"\n}\n', mock: 'mock_data "aws_secretsmanager_secret_version" {\n    defaults = { secret_string = "PLANTED-SECRET-VALUE" }\n  }', value: 'data.aws_secretsmanager_secret_version.planted.secret_string' },
  azure: { written: undefined, kind: 'azurerm_key_vault_secret', reads: 'data "azurerm_key_vault_secret" "planted" {\n  name         = "signing-key"\n  key_vault_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/x/providers/Microsoft.KeyVault/vaults/x"\n}\n', mock: 'mock_data "azurerm_key_vault_secret" {\n    defaults = { value = "PLANTED-SECRET-VALUE" }\n  }', value: 'data.azurerm_key_vault_secret.planted.value' },
} as const;
const wanted = (process.env['CLOUDS'] ?? CLOUDS.join(' ')).split(' ') as (keyof typeof OF)[];

for (const cloud of wanted) {
  describe(cloud, () => {
    let module: ReturnType<typeof openModule>;
    let tested: ReturnType<typeof module.test>;
    before(() => {
      module = openModule(cloud);
      writable(module, cloud);
      const { status, said } = module.tofu('init', '-backend=false', '-lockfile=readonly');
      assert.equal(status, 0, said);
      tested = module.test();
    });
    after(() => module.close());

    test('it is written as OpenTofu writes it, is valid, and its lock file has every provider for all systems', () => {
      const format = module.tofu('fmt', '-check', '-recursive', '-diff');
      assert.equal(format.status, 0, format.said);
      const valid = module.tofu('validate');
      assert.equal(valid.status, 0, valid.said);
      const lock = readFileSync(join(MODULES, cloud, '.terraform.lock.hcl'), 'utf8');
      for (const provider of lock.split(/^provider /m).slice(1)) assert.ok((provider.match(/"h1:/g) ?? []).length >= 5, 'hashes for one system alone would stop everybody else');
    });

    test('its own tests pass, all of them', () => {
      assert.equal(tested.status, 0, tested.said);
      assert.deepEqual(tested.runs.filter(({ status }) => status !== 'pass'), []);
      for (const run of ['everything', 'places_first', 'schema_ahead', 'nobody_reads', 'accepted_by_name', 'chart', 'a_tag', 'no_word_about_the_reader', 'a_reference_without_a_place']) assert.ok(tested.runs.some((one) => one.run === run), run);
    });

    test('no plan and no state has a secret, or anything that makes one', () => {
      assert.doesNotMatch(tested.said, /Failed to render/);
      const seen = tested.states.map(({ run }) => run);
      for (const run of ['everything', 'places_first', 'schema_ahead', 'nobody_reads', 'accepted_by_name', 'chart']) assert.ok(seen.includes(run), `the state of ${run} was not looked at`);
      for (const { file, run, found } of tested.states) assert.deepEqual(secretsIn(found, { planted: PLANTED, written: OF[cloud].written }), [], `${file} ${run}`);
    });

    test('a chart takes the values of the module, and lets the pods reach that one database', () => {
      const chart = openChart();
      try {
        const { outputs } = tested.states.find(({ run }) => run === 'chart')!.found.values;
        writeFileSync(join(chart.base, 'examples/cloud.json'), JSON.stringify(outputs.chart_values.value));
        const objects = chart.objects(chart.render({ files: ['examples/kubernetes.yaml', 'examples/cloud.json'], packKeys: '' }));
        const pods = objects.filter(({ kind }) => kind === 'Deployment');
        assert.ok(pods.length > 0);
        for (const pod of pods) assert.equal(pod['spec'].template.spec.containers[0].image, `ghcr.io/example/ameen@sha256:${'0'.repeat(64)}`);
        const { to } = outputs.chart_values.value.network.database;
        const rules = objects.filter(({ kind }) => kind === 'NetworkPolicy').flatMap((policy) => policy['spec'].egress ?? []);
        assert.ok(rules.some((rule: { to?: unknown }) => JSON.stringify(rule.to) === JSON.stringify(to)), JSON.stringify(rules));
      } finally {
        chart.close();
      }
    });
  });

  for (const file of ['serverless', 'cluster'] as const) {
    test(`${cloud}, ${file}: every assertion notices the breach it is there for`, () => breached(cloud, file, BREACHES[cloud]![file]));
  }

  test(`${cloud}: every refusal is made by the condition it is there for`, () => unrefused(cloud));

  test(`${cloud}: another database can take the place of the first by its name, and no plan removes what holds data`, () => kept(cloud));

  test(`${cloud}: the module takes what the guide has an operator write`, () => guided(cloud));

  test(`${cloud}: a secret that a module read or made is found in its state`, () => {
    const module = openModule(cloud);
    writable(module, cloud);
    try {
      const { reads, mock, value, kind } = OF[cloud];
      const tests = readFileSync(join(module.at, 'tests/serverless.tftest.hcl'), 'utf8').replaceAll('\r\n', '\n');
      const [provider = ''] = /^mock_provider "(google|aws|azurerm)" \{\n/m.exec(tests) ?? [];
      writeFileSync(join(module.at, 'planted.tf'), `${reads}\noutput "planted" {\n  value     = ${value}\n  sensitive = true\n}\n`);
      module.change([{ file: 'tests/serverless.tftest.hcl', from: provider, to: `${provider}  ${mock}\n` }]);
      const init = module.tofu('init', '-backend=false', '-lockfile=readonly');
      assert.equal(init.status, 0, init.said);
      const { states, said } = module.test('serverless.tftest.hcl');
      const found = states.flatMap((one) => secretsIn(one.found, { planted: PLANTED, written: OF[cloud].written }));
      assert.ok(found.includes('the planted secret is in it') && found.some((line) => line.includes(`a ${kind} puts a secret into the state`)), `${found.join('\n')}\n${said}`);
    } finally {
      module.close();
    }
  });
}

/**
 * OpenTofu 1.13 cannot write down the state of a test in which there is an ephemeral value. So where states are looked
 * through, a word stands in for the first password of Azure's administrator. The breaches and the guide are tried without this.
 */
function writable(module: ReturnType<typeof openModule>, cloud: string): void {
  if (cloud !== 'azure') return;
  const [block = ''] = /^ephemeral "random_password" "first" \{\n[\s\S]*?^\}\n/m.exec(readFileSync(join(module.at, 'database.tf'), 'utf8').replaceAll('\r\n', '\n')) ?? [];
  module.change([{ file: 'database.tf', from: block, to: '' }, { file: 'database.tf', from: 'ephemeral.random_password.first.result', to: 'file("planted.txt")' }]);
  // From a file, because a plan has the source of the module in it.
  writeFileSync(join(module.at, 'planted.txt'), PLANTED);
}

/** All of them at once: each assertion is looked at whatever the others say. */
function breached(cloud: string, file: keyof Breaches, breaches: Breaches[typeof file]): void {
  const module = openModule(cloud);
  try {
    const asserted = [...readFileSync(join(module.at, `tests/${file}.tftest.hcl`), 'utf8').matchAll(/error_message = "(.+)"/g)].map(([, words]) => words);
    assert.ok(asserted.length > 0);
    assert.deepEqual(asserted.filter((words) => !breaches.some(([noticed]) => noticed === words)), [], 'an assertion that nobody saw fail');
    module.change(breaches.flatMap(([, change]) => (change === undefined ? [] : [change])));
    const init = module.tofu('init', '-backend=false', '-lockfile=readonly');
    assert.equal(init.status, 0, init.said);
    module.apart(`${file}.tftest.hcl`);
    const { status, faults, said } = module.test();
    assert.equal(status, 1, said);
    assert.deepEqual(breaches.map(([noticed]) => noticed).filter((words) => !faults.some((fault) => fault.includes(words))), [], `not noticed. It said:\n${said}`);
  } finally {
    module.close();
  }
}

/** With conditions that always hold, no run of the refusals is one any more. */
function unrefused(cloud: string): void {
  const module = openModule(cloud);
  try {
    for (const name of readdirSync(module.at).filter((one) => one.endsWith('.tf'))) {
      const text = readFileSync(join(module.at, name), 'utf8');
      writeFileSync(join(module.at, name), text.replaceAll(/^( +condition +=) /gm, '$1 true || '));
    }
    const init = module.tofu('init', '-backend=false', '-lockfile=readonly');
    assert.equal(init.status, 0, init.said);
    const refusals = module.apart('refused.tftest.hcl');
    assert.ok(refusals.length > 10);
    const { unrefused: noticed, said } = module.test();
    assert.deepEqual(noticed.sort(), refusals.sort(), said);
  } finally {
    module.close();
  }
}

const DATABASE = { gcp: 'google_sql_database_instance.this.name', aws: 'aws_db_instance.this.identifier', azure: 'azurerm_postgresql_flexible_server.this.name' } as const;
/** What holds data. */
const PROTECTED = { gcp: ['google_sql_database_instance.this'], aws: ['aws_db_instance.this'], azure: ['azurerm_key_vault.this', 'azurerm_postgresql_flexible_server.this'] } as const;

/** After a restore the state has the new one by an import, and the module takes its name. When a test has ended OpenTofu destroys what it made: the plan for that is refused, unless the word for it is there. */
function kept(cloud: keyof typeof OF): void {
  const module = openModule(cloud);
  try {
    const [stands = ''] = readFileSync(join(module.at, 'tests/serverless.tftest.hcl'), 'utf8').replaceAll('\r\n', '\n').split(/^run /m);
    const write = (file: string, more: string): void => writeFileSync(join(module.at, `tests/${file}.tftest.hcl`), `${stands}run "restored" {\n  variables {\n    database = { instance = "ameen-2" }\n${more}  }\n  assert {\n    condition     = ${DATABASE[cloud]} == "ameen-2" && output.database_instance == "ameen-2"\n    error_message = "another name"\n  }\n}\n`);
    write('stays', '');
    write('goes', '    accept_removal_of_the_database = true\n');
    const init = module.tofu('init', '-backend=false', '-lockfile=readonly');
    assert.equal(init.status, 0, init.said);
    const refused = (file: string): string[] => {
      const { runs, faults, said } = module.test(`${file}.tftest.hcl`);
      assert.deepEqual(runs, [{ run: 'restored', status: 'pass' }], said);
      return faults.flatMap((fault) => /instance (\S+) has prevent_destroy set/.exec(fault)?.[1] ?? []).sort();
    };
    assert.deepEqual(refused('stays'), PROTECTED[cloud]);
    assert.deepEqual(refused('goes'), []);
  } finally {
    module.close();
  }
}

/** The guide's terraform.tfvars for both choices, with the files where it puts them, before and after the images are named. */
function guided(cloud: keyof typeof OF): void {
  const module = openModule(cloud);
  try {
    const guide = readFileSync(join(repoRoot, 'docs/guides/clouds.md'), 'utf8').replaceAll('\r\n', '\n');
    const [first = '', ...others] = [...guide.matchAll(/^```hcl\n([\s\S]*?)^```$/gm)].map(([, text = '']) => text).filter((text) => ({ gcp: /europe-west3/, aws: /eu-central-1|security_group/, azure: /germanywestcentral|subnet_prefix/ })[cloud].test(text));
    const [other = ''] = others;
    assert.ok(others.length === 1 && first.includes('serverless = {') && other.includes('cluster = {'));
    const place = first.split('\n').filter((line) => /^(project|account|subscription|region) /.test(line)).join('\n');
    cpSync(join(module.at, 'tests/config'), join(module.at, 'config'), { recursive: true });
    for (const name of ['values.yaml', 'pack-keys.json']) cpSync(join(module.at, 'tests/config', name), join(module.at, name));
    const digest = `ghcr.io/example/ameen@sha256:${'0'.repeat(64)}`;
    const images = { serverless: `schema_image = "${digest}"\nimage = "${digest}"`, cluster: `image = "${digest}"` };
    for (const [kind, written] of [['serverless', first], ['cluster', `${place}\n${other}`]] as const) {
      const [stands = ''] = readFileSync(join(module.at, `tests/${kind}.tftest.hcl`), 'utf8').replaceAll('\r\n', '\n').split(/^variables \{$/m);
      writeFileSync(join(module.at, `tests/guide_${kind}.tftest.hcl`), `${stands}variables {\n${written}}\n\nrun "first" {\n}\n\nrun "then" {\n  variables {\n${images[kind]}\n  }\n}\n`);
    }
    const init = module.tofu('init', '-backend=false', '-lockfile=readonly');
    assert.equal(init.status, 0, init.said);
    for (const kind of ['serverless', 'cluster']) {
      const { status, runs, said } = module.test(`guide_${kind}.tftest.hcl`);
      assert.equal(status, 0, said);
      assert.deepEqual(runs, [{ run: 'first', status: 'pass' }, { run: 'then', status: 'pass' }]);
    }
  } finally {
    module.close();
  }
}
