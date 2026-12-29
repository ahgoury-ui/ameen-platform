/** The guide for clouds and the modules agree, and its blocks for secrets and jobs run as they are written, with stand-ins for the vendors' programs. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MODULES } from '../lib/tofu.mjs';
import { repoRoot } from './helpers.js';
import { place, shell } from './shell-place.js';

const GUIDE = readFileSync(join(repoRoot, 'docs/guides/clouds.md'), 'utf8').replaceAll('\r\n', '\n');
const TITLES = { gcp: 'Google Cloud', aws: 'AWS', azure: 'Azure' } as const;
type Cloud = keyof typeof TITLES;
const CLOUDS = Object.keys(TITLES) as Cloud[];
const section = (title: string): string => GUIDE.split(/^## /m).find((part) => part.startsWith(`${title}\n`)) ?? '';
const blocks = (text: string): { language: string; text: string }[] => [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(([, language = '', body = '']) => ({ language, text: body }));
const block = (cloud: Cloud, words: string): string => {
  const found = blocks(section(TITLES[cloud])).filter(({ text }) => text.includes(words));
  assert.equal(found.length, 1, `${cloud}: ${words}`);
  return found[0]!.text;
};
const source = (cloud: Cloud, file: string): string => readFileSync(join(MODULES, cloud, file), 'utf8');
/** The secrets that the tests of the module know. */
const secretsOf = (cloud: Cloud): string[] => {
  const [, list = ''] = /\[((?:"[a-z-]+"(?:, )?)+)\]\)?\n\s+error_message = "a place for each secret"/.exec(source(cloud, 'tests/serverless.tftest.hcl')) ?? [];
  return list.split(', ').map((name) => name.replaceAll('"', '')).sort();
};

test('what the guide asks a module for is one of its outputs, and every block is one that a shell can read', () => {
  for (const cloud of CLOUDS) {
    const asked = [...section(TITLES[cloud]).matchAll(/tofu output -(?:raw|json) (\w+)/g)].map(([, name]) => name);
    assert.ok(asked.length > 0, cloud);
    for (const name of asked) assert.ok(source(cloud, 'outputs.tf').includes(`output "${name}"`), `${cloud}: ${name}`);
  }
  const written = blocks(GUIDE).filter(({ language }) => language === '');
  assert.ok(written.length > 12);
  for (const { text } of written) {
    const { status, stderr } = spawnSync(shell, ['-n'], { input: text, encoding: 'utf8' });
    assert.equal(status, 0, `${stderr}\n${text}`);
  }
});

test('the names in the guide are those of the modules', () => {
  for (const cloud of CLOUDS) {
    const [, names = ''] = /names="([a-z -]+)"/.exec(section(TITLES[cloud])) ?? [];
    assert.deepEqual(names.split(' ').sort(), secretsOf(cloud), cloud);
    assert.match(source(cloud, 'variables.tf'), /default {5}= "ameen"/);
    for (const job of ['roles', 'migrate']) assert.match(source(cloud, 'jobs.tf'), new RegExp(`^ {4}${job} = \\{`, 'm'));
    for (const word of ['reader', 'restarted', 'more_secrets', 'model_first_start', 'instance']) assert.match(source(cloud, 'variables.tf'), new RegExp(`^ +${word} +=`, 'm'), `${cloud}: ${word}`);
  }
});

const VALUES = Object.fromEntries(['admin-password', 'owner-password', 'service-password', 'signing-key', 'wrapping-key', 'api-key-pepper', 'model-key'].map((name) => [name, `VALUE-OF-${name}`]));
/** Each stand-in writes down how it was called, and what it was given beside that. */
const CALLS: Record<Cloud, readonly [program: string, text: string]> = {
  gcp: ['gcloud', 'echo "$*" >> calls\ncase "$*" in *--data-file=-*) printf "%s|" "$4" >> given; cat >> given; echo >> given ;; esac'],
  aws: ['aws', 'echo "$*" >> calls\nprintf "%s|" "$4" >> given; cat secrets/one-line >> given; echo >> given'],
  azure: ['az', 'echo "$*" >> calls\ncase "$*" in *"secret set"*) printf "%s|" "$7" >> given; cat secrets/one-line >> given; echo >> given ;; esac'],
};

function fill(t: TestContext, cloud: Cloud) {
  const at = place(t);
  mkdirSync(join(at.work, 'secrets'));
  at.program('tofu', 'echo "output-$3"');
  at.program(...CALLS[cloud]);
  const write = (name: string, text: string) => writeFileSync(join(at.work, 'secrets', name), text);
  for (const [name, value] of Object.entries(VALUES)) write(name, `${value}\r\n`);
  return { ...at, write, step: () => at.run(block(cloud, 'names="'), { PROJECT: 'demo-project' }), read: (name: string) => readFileSync(join(at.work, name), 'utf8') };
}

for (const cloud of CLOUDS) {
  test(`${cloud}: each secret goes to its place without the end of its line, and none but the administrator's password is on a command line`, (t) => {
    const at = fill(t, cloud);
    const { status, said } = at.step();
    assert.equal(status, 0, said);
    const given = at.read('given').trim().split('\n').sort();
    const prefix = { gcp: 'ameen-', aws: 'ameen/', azure: '' }[cloud];
    assert.deepEqual(given, secretsOf(cloud).map((name) => `${prefix}${name}|${VALUES[name]}`).sort());
    const onLines = [...at.read('calls').matchAll(/VALUE-OF-([a-z-]+)/g)].map(([, name]) => name);
    assert.deepEqual(onLines, cloud === 'aws' ? [] : ['admin-password']);
    assert.doesNotMatch(said, /VALUE-OF/);
    assert.throws(() => at.read('secrets/one-line'), 'nothing is left lying about');
  });

  test(`${cloud}: with one secret missing or empty nothing is written`, (t) => {
    const at = fill(t, cloud);
    for (const name of secretsOf(cloud)) {
      at.write(name, '');
      const { status, said } = at.step();
      assert.ok(status !== 0 && said.includes(`secrets/${name} is missing or empty`), said);
      assert.throws(() => at.read('calls'));
      at.write(name, 'x');
    }
  });
}

test('the secrets are made once, each of its own, and one that could not be made leaves nothing', (t) => {
  const at = place(t);
  const [make] = blocks(section('The same in all three')).filter(({ text }) => text.includes('make signing-key'));
  const run = () => at.run(make!.text, { AMEEN_IMAGE: 'registry.example/ameen@sha256:0', ENGINE: 'engine' });
  at.program('engine', 'exit 125');
  assert.match(run().said, /signing-key could not be made/);
  at.program('engine', 'echo "[$*]"');
  assert.equal(run().status, 0);
  const read = (name: string) => readFileSync(join(at.work, 'secrets', name), 'utf8');
  const made = ['admin-password', 'api-key-pepper', 'owner-password', 'service-password'].map(read);
  assert.equal(new Set(made).size, 4);
  for (const one of made) assert.match(one, /^[0-9a-f]{64}\r?\n$/);
  assert.match(read('signing-key'), /run --rm registry\.example\/ameen@sha256:0 tools\/make-signing-key\.mjs/);
  assert.match(read('wrapping-key'), /run --rm registry\.example\/ameen@sha256:0 tools\/make-wrapping-key\.mjs/);
  assert.equal(run().status, 0);
  assert.deepEqual(['admin-password', 'api-key-pepper', 'owner-password', 'service-password'].map(read), made);
});

test('a job that failed, or was not started, ends the block with an error, and one that worked does not', (t) => {
  const at = place(t);
  at.program('tofu', 'echo net');
  const aws = (task: string, code: string) => {
    at.program('aws', `case "$*" in *run-task*) echo "${task}" ;; *lastStatus*) echo STOPPED ;; *exitCode*) echo "${code}" ;; esac`);
    return at.run(block('aws', 'run-task'), { job: 'migrate' });
  };
  assert.equal(aws('arn:aws:ecs:x', '0').status, 0);
  for (const [task, code, said] of [['arn:aws:ecs:x', '1', /migrate ended with 1/], ['arn:aws:ecs:x', 'None', /migrate ended with None/], ['None', '0', /was not started/]] as const) {
    const done = aws(task, code);
    assert.ok(done.status !== 0 && said.test(done.said), done.said);
  }
  const azure = (run: string, status: string) => {
    at.program('az', `case "$*" in *"job start"*) echo "${run}" ;; *) echo "${status}" ;; esac`);
    return at.run(block('azure', 'job start'), { job: 'roles' });
  };
  assert.equal(azure('one', 'Succeeded').status, 0);
  for (const [run, status, said] of [['one', 'Failed', /roles ended: Failed/], ['', 'Succeeded', /was not started/]] as const) {
    const done = azure(run, status);
    assert.ok(done.status !== 0 && said.test(done.said), done.said);
  }
  assert.equal([...block('gcp', 'jobs execute').matchAll(/^gcloud run jobs execute ameen-(roles|migrate) .* --wait$/gm)].length, 2);
});
