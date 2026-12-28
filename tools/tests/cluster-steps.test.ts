/** The blocks of the guide that make and move files, run as they are written, with stand-ins for the programs of a cluster. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { STEPS } from '../cluster/guide.js';

/** On Windows the shell that comes with Git, which this repository needs anyhow. */
const shell = process.platform === 'win32' ? join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../usr/bin/sh.exe') : 'sh';

function place(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-steps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [work, bin] = [join(folder, 'work'), join(folder, 'bin')];
  for (const directory of [work, bin]) mkdirSync(directory);
  const program = (name: string, text: string): void => (writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`), chmodSync(join(bin, name), 0o755));
  const run = (step: string, env: Record<string, string> = {}) => {
    // The shell of Git puts its own programs first, so ours are put before them inside.
    const { status, stdout, stderr } = spawnSync(shell, ['-c', `PATH="$(cd ../bin && pwd):$PATH"\n${step}`], { cwd: work, encoding: 'utf8', env: { ...process.env, PATH: [process.env['PATH'], join(shell, '..')].join(delimiter), serves: 'ameen-green', ...env } });
    return { status, said: `${stdout}${stderr}`, last: stdout.trim().split('\n').at(-1) };
  };
  return { work, program, run, files: () => readdirSync(work).sort(), write: (name: string, text: string) => writeFileSync(join(work, name), text) };
}
const IMAGE = { AMEEN_IMAGE: 'registry.example/ameen@sha256:0', ENGINE: 'engine' };

test('the keys: a step that fails leaves no file, and what is there is kept', (t) => {
  const { program, run, files, work } = place(t);
  const without = run(STEPS.keys, { ...IMAGE, AMEEN_IMAGE: '' });
  assert.ok(without.status !== 0 && /name the image/.test(without.said), without.said);
  for (const broken of ['exit 125', 'exit 0', 'echo half; exit 1']) {
    program('engine', broken);
    const { status, said } = run(STEPS.keys, IMAGE);
    assert.ok(status !== 0 && /signing-key could not be made/.test(said), said);
    assert.deepEqual(files(), [], broken);
  }
  program('engine', 'echo "[$*]"');
  assert.equal(run(STEPS.keys, IMAGE).status, 0);
  assert.deepEqual(files(), ['api-key-pepper', 'backup-key', 'signing-key']);
  assert.match(readFileSync(join(work, 'signing-key'), 'utf8'), /run --rm registry\.example\/ameen@sha256:0 tools\/make-signing-key\.mjs/);
  const key = readFileSync(join(work, 'backup-key'), 'utf8');
  assert.equal(Buffer.from(key, 'base64url').length, 32);
  assert.equal(run(STEPS.keys, IMAGE).status, 0);
  assert.equal(readFileSync(join(work, 'backup-key'), 'utf8'), key);
});

test('the secrets: with one file missing or empty nothing is made', (t) => {
  const { program, run, files, write, work } = place(t);
  program('kubectl', 'echo "$*" >> made');
  const names = ['service-url', 'owner-url', 'backup-url', 'model-key', 'signing-key', 'api-key-pepper', 'backup-key'];
  for (const name of names) write(name, 'x');
  for (const empty of names) {
    write(empty, '');
    const { status, said } = run(STEPS.secrets);
    assert.ok(status !== 0 && said.includes(`${empty} is missing or empty`), said);
    assert.ok(!files().includes('made'), empty);
    write(empty, 'x');
  }
  assert.equal(run(STEPS.secrets).status, 0);
  assert.equal(readFileSync(join(work, 'made'), 'utf8').trim().split('\n').length, 8);
});

test('the newest backup is carried out whole or not at all, and in again without going over one that is there', (t) => {
  const { program, run, files, write, work } = place(t);
  const store = join(work, '../store');
  mkdirSync(store);
  const [older, newest] = ['ameen-20261227T023000000Z.backup', 'ameen-20261228T023000000Z.backup'];
  program('helm', 'exit 0');
  // As in the pod: the program and its arguments after `-e`, with the volume at another place.
  program('kubectl', `while [ "$1" != -e ]; do shift; done; code=$(printf %s "$2" | sed "s#\\"/backups\\"#process.env.STORE#g"); file=\${3:+"$STORE/\${3#/backups/}"}; [ -z "$CUT" ] || case "$2" in *createHash*) ;; *createReadStream*) echo cut; exit 0;; esac; exec "$NODE" -e "$code" $file`);
  const env = { STORE: store.replaceAll('\\', '/'), NODE: process.execPath.replaceAll('\\', '/'), CUT: '' };
  const none = run(STEPS.carryOut, env);
  assert.ok(none.status !== 0 && /there is no backup/.test(none.said), none.said);
  const bytes = Buffer.from(Array.from({ length: 200_000 }, (_, at) => at % 251));
  writeFileSync(join(store, older), 'older');
  writeFileSync(join(store, newest), bytes);
  const cut = run(STEPS.carryOut, { ...env, CUT: '1' });
  assert.ok(cut.status !== 0 && /did not arrive whole/.test(cut.said), cut.said);
  assert.deepEqual(files(), []);
  const { status, last, said } = run(STEPS.carryOut, env);
  assert.deepEqual([status, last], [0, newest], said);
  assert.ok(readFileSync(join(work, newest)).equals(bytes));

  const carryIn = STEPS.carryIn.replaceAll('<file>', newest);
  write(newest, 'another');
  assert.notEqual(run(carryIn, env).status, 0);
  assert.ok(readFileSync(join(store, newest)).equals(bytes), 'the one that is there stays');
  rmSync(join(store, newest));
  assert.equal(run(carryIn, env).status, 0);
  assert.equal(readFileSync(join(store, newest), 'utf8'), 'another');
  assert.ok(existsSync(join(store, older)));
});
