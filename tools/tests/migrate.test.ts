import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { makeTree, repoRoot } from './helpers.js';

/** Runs tools/migrate.mjs on the sources, with only these store settings. PostgreSQL is covered in packages/store/tests. */
function migrate(settings: Record<string, string>, ...more: string[]): { status: number | null; output: string } {
  const { STORE, STORE_PATH, STORE_URL_REF, ...env } = process.env;
  const args = ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(repoRoot, 'tools/migrate.mjs'), ...more];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { env: { ...env, ...settings }, encoding: 'utf8' });
  return { status, output: (stdout + stderr).trim() };
}

test('migrate applies what is pending to the configured file, once', (t) => {
  const settings = { STORE: 'sqlite', STORE_PATH: join(makeTree(t, {}), 'store.db') };
  assert.deepEqual(migrate(settings), { status: 0, output: 'migrate: applied 0001_initial, 0002_erasures' });
  assert.deepEqual(migrate(settings), { status: 0, output: 'migrate: nothing to do' });
  assert.deepEqual(migrate(settings, '--expand-only'), { status: 0, output: 'migrate: nothing to do' });
  assert.equal(migrate(settings, '--expand-olny').status, 1, 'a word it does not know is not passed over');
});

test('migrate says which statement of which migration failed', (t) => {
  const path = join(makeTree(t, {}), 'store.db');
  const other = new DatabaseSync(path);
  other.exec('CREATE TABLE documents (x INTEGER)');
  other.close();
  const { status, output } = migrate({ STORE: 'sqlite', STORE_PATH: path });
  assert.equal(status, 1);
  assert.match(output, /^migrate: internal: migration 0001_initial, statement \d+: .*documents already exists/);
});

test('migrate with the offline defaults has nothing to do, and a missing setting or secret fails with its name', () => {
  assert.deepEqual(migrate({}), { status: 0, output: 'migrate: the memory store has no schema' });
  const { status, output } = migrate({ STORE: 'postgres' });
  assert.equal(status, 1);
  assert.match(output, /store\.urlRef/);
  assert.match(migrate({ STORE: 'postgres', STORE_URL_REF: 'env:NOT_SET_ANYWHERE' }).output, /env:NOT_SET_ANYWHERE/);
});
