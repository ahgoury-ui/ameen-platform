/** The commands of the guide that move the old database of a Compose installation, run as they are written, with a stand-in for `docker`. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './server-helpers.js';

const guide = readFileSync(join(ROOT, 'docs/guides/deploy.md'), 'utf8');
const between = (from: string, to: string): string => {
  const at = guide.indexOf(from);
  assert.ok(at >= 0, from);
  return guide.slice(at + from.length, guide.indexOf(to, at + from.length)).replaceAll('<file>', 'one.backup');
};
const RESTORE = between('# Compose\nimage=', '\n\n#').replace(/^/, 'image=');
const BACK = between('was not copied to its end:\n\n```\n', '\n```');
const SH = ['/bin/sh', 'C:/Program Files/Git/bin/sh.exe'].find((path) => existsSync(path));

/** What docker is asked to do, without what only looks. `fails` is the command that ends with an error. */
function done(steps: string, { kept, image = 'postgres@sha256:1', fails = 'nothing' }: { readonly kept: boolean; readonly image?: string; readonly fails?: string }): string[] {
  const docker = `docker() { case "$*" in
    "compose config"*) echo "${image}" ;;
    "volume inspect"*) return ${kept ? 0 : 1} ;;
    *) echo "did $*" >&2; case "$*" in *"${fails}"*) return 1 ;; esac ;;
  esac; }\n`;
  const { stderr, error } = spawnSync(SH as string, ['-c', docker + steps], { encoding: 'utf8' });
  assert.equal(error, undefined);
  assert.doesNotMatch(stderr, /syntax|not found/);
  return stderr.split('\n').filter((line) => line.startsWith('did ')).map((line) => line.slice(4));
}

const options = { skip: SH === undefined ? 'no shell here to run the commands with' : false };

test('a restore keeps the old database, and one that is kept already is never written over', options, () => {
  const steps = done(RESTORE, { kept: false });
  assert.deepEqual(steps.map((step) => /^(compose (?:down|up|run)|run|volume rm)/.exec(step)?.[1]), ['compose down', 'run', 'volume rm', 'compose up', 'compose run', 'compose up']);
  assert.match(steps[1] ?? '', /ameen_postgres:\/from:ro .*ameen_postgres_before:\/to .*postgres@sha256:1 -c cp -a \/from\/\. \/to\/ && sync && touch \/to\/copy-is-whole$/, 'the mark comes last');
  assert.deepEqual(done(RESTORE, { kept: true }), [], 'the whole block once more, after a restore that failed');
  assert.deepEqual(done(RESTORE, { kept: false, image: '' }), []);
});

test('what follows a step that failed is not done', options, () => {
  assert.equal(done(RESTORE, { kept: false, fails: 'ameen_postgres_before:/to' }).some((step) => step.startsWith('volume rm')), false, 'the old database is there while its copy is not whole');
  assert.match(done(RESTORE, { kept: false, fails: 'restore /backups' }).at(-1) ?? '', /restore \/backups/, 'no server on a restore that failed');
});

test('the way back removes nothing unless the old database is there to come back', options, () => {
  const steps = done(BACK, { kept: true });
  assert.match(steps[0] ?? '', /--entrypoint ls .*\/from\/copy-is-whole$/);
  assert.match(steps[3] ?? '', /ameen_postgres_before:\/from:ro .*ameen_postgres:\/to .*&& rm \/to\/copy-is-whole$/, 'the mark does not come along, where it would vouch for the next copy');
  assert.equal(done(BACK, { kept: true, fails: '--entrypoint ls' }).length, 1, 'a copy that was cut off is no database to go back to');
  assert.deepEqual(done(BACK, { kept: false }), []);
  assert.deepEqual(done(BACK, { kept: true, image: '' }), []);
});

test('the old SQLite database is moved away for a restore, and the keys of the tenants stay where the restore looks for them', options, (t) => {
  const steps = between('# systemd with SQLite; the file of the backup belongs to the user ameen\n', '\nsudo journalctl');
  const root = mkdtempSync(join(tmpdir(), 'ameen-restore-steps-')).replaceAll('\\', '/');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'ameen/ameen.db.keys'), { recursive: true });
  for (const name of ['ameen.db', 'ameen.db-wal', 'ameen.db-shm', 'ameen.db.keys/demo-shop.1.key', 'ameen.env']) writeFileSync(join(root, 'ameen', name), name);
  const stand = 'sudo() { "$@"; }\nsystemctl() { echo "did systemctl $*" >&2; }\n';
  const { stderr, status } = spawnSync(SH as string, ['-c', stand + steps.replaceAll('/var/lib', root)], { encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  assert.deepEqual(readdirSync(join(root, 'ameen-before')).sort(), ['ameen.db', 'ameen.db-shm', 'ameen.db-wal']);
  assert.deepEqual(readdirSync(join(root, 'ameen')).sort(), ['ameen.db.keys', 'ameen.env']);
  assert.deepEqual(readdirSync(join(root, 'ameen/ameen.db.keys')), ['demo-shop.1.key']);
  assert.deepEqual(stderr.split('\n').filter((line) => line.startsWith('did ')), ['did systemctl stop ameen', 'did systemctl start ameen-restore@one.backup', 'did systemctl start ameen']);
});

test('the check of a machine with systemd moves the old database by the step of the guide, and removes nothing by a pattern that also meets the keys', () => {
  const check = readFileSync(join(ROOT, 'tools/test-vm.mjs'), 'utf8');
  assert.doesNotMatch(check, /ameen\.db\*/);
  const step = /const AWAY = (\/.*\/)\.exec\(/.exec(check)?.[1] ?? '';
  const found = new RegExp(step.slice(1, -1)).exec(guide)?.[1] ?? '';
  assert.match(found, /^sh -c 'for file in \/var\/lib\/ameen\/ameen\.db \/var\/lib\/ameen\/ameen\.db-\*; do .* mv "\$file" \/var\/lib\/ameen-before\/ .*done'$/);
  assert.match(check, /\$\{AWAY\}/);
});
