import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeTree, repoRoot, runTool } from './helpers.js';

/*
 * "pg" is an optional dependency. Where it is missing, everything about PostgreSQL is skipped and
 * says why, or fails where PostgreSQL is required, although a database address is given.
 */
const URL = 'postgres://nobody@127.0.0.1:1/none';
const REASON = /"pg" is not installed/;

/** Makes the import of "pg" fail as it does when the package is absent. */
const HIDE = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from 'node:module';
  registerHooks({ resolve(name, context, next) {
    if (name === 'pg') throw Object.assign(new Error('Cannot find package pg'), { code: 'ERR_MODULE_NOT_FOUND' });
    return next(name, context);
  } });`)}`;

function runHidden(args: string[], env: NodeJS.ProcessEnv): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--import', HIDE, ...args], {
    cwd: repoRoot, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, REQUIRE_POSTGRES: '', ...env },
  });
  return { status, output: stdout + stderr };
}

test('without pg the PostgreSQL tests are skipped with the reason, or fail where they are required', () => {
  for (const file of ['postgres', 'postgres-conformance', 'postgres-filters', 'postgres-notices', 'postgres-upkeep']) {
    const args = ['--test-reporter=tap', `packages/store/tests/${file}.test.ts`];
    const skipped = runHidden(args, { TEST_POSTGRES_URL: URL });
    assert.equal(skipped.status, 0, skipped.output);
    assert.match(skipped.output, /# SKIP .*"pg" is not installed/);
    const required = runHidden(args, { TEST_POSTGRES_URL: URL, REQUIRE_POSTGRES: '1' });
    assert.equal(required.status, 1, required.output);
    assert.match(required.output, REASON);
  }
});

test('without pg the container script says so', () => {
  const { status, output } = runHidden(['tools/test-postgres.mjs'], {});
  assert.equal(status, 1, output);
  assert.match(output, REASON);
});

test('without pg the store mutations run on the other adapters, or fail where PostgreSQL is required', async (t) => {
  const root = makeTree(t, {});
  for (const path of ['packages/kernel/src', 'packages/store/src', 'packages/store/tests', 'packages/store/migrations']) cpSync(join(repoRoot, path), join(root, path), { recursive: true });
  const mutate = (env: NodeJS.ProcessEnv): ReturnType<typeof runTool> => runTool('mutate-store-tenant-filters.mjs', root, { TEST_POSTGRES_URL: URL, REQUIRE_POSTGRES: '', ...env }, ['--only', 'limit before tenant filter']);
  const { code, output } = await mutate({});
  assert.equal(code, 0, output);
  assert.match(output, /sqlite: [1-9]\d* killed, 0 not/);
  assert.match(output, /PostgreSQL NOT run: the optional package "pg" is not installed/);
  const required = await mutate({ REQUIRE_POSTGRES: '1' });
  assert.equal(required.code, 1, required.output);
  assert.match(required.output, REASON);
});
