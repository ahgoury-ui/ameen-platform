import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LAYERS } from '../lib/layers.mjs';
import { STRIDE } from '../lib/threat-model.mjs';
import { makeTree, manifest, repoRoot, runTool, type Tree } from './helpers.js';

/** A registry nobody listens on: verify must work without a network. The small trees have no store to mutate. */
const OFFLINE = { npm_config_registry: 'http://127.0.0.1:1/', VERIFY_WITHOUT_STORE: '1' };

/** The smallest tree on which every stage of verify has something real to do and passes. */
const CLEAN: Tree = {
  'package.json': JSON.stringify({ name: 'x', version: '1.0.0', type: 'module', dependencies: { shipped: '1.0.0' } }),
  'package-lock.json': JSON.stringify({
    name: 'x',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: { '': { name: 'x', version: '1.0.0', dependencies: { shipped: '1.0.0' } }, 'node_modules/shipped': { version: '1.0.0' } },
  }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, module: 'NodeNext', types: [], paths: { '@ameen/*': ['./packages/*/src/index.ts'] } },
    include: ['packages/*/src'],
  }),
  'packages/kernel/package.json': manifest('kernel', { type: 'module' }),
  'packages/kernel/src/index.ts': 'export const kernel = 1;\n',
  'packages/kernel/tests/a.test.mjs': "import { test } from 'node:test';\ntest('fixture test ran', () => {});\n",
  'packages/store/package.json': manifest('store', { type: 'module' }),
  'packages/store/src/index.ts': "export { kernel } from '@ameen/kernel';\n",
};

const verify = (root: string) => runTool('verify.mjs', root, OFFLINE);

test('verify passes on a clean tree, offline, and runs every stage in order', async (t) => {
  const { code, output } = await verify(makeTree(t, CLEAN));
  assert.equal(code, 0, output);
  const stages = [...output.matchAll(/^PASS {2}(.+?) \(/gm)].map((match) => match[1]);
  assert.deepEqual(stages, ['typecheck', 'console', 'boundaries', 'size', 'tests', 'banned words', 'pack evaluations', 'dependency audit']);
  assert.match(output, /fixture test ran/);
  assert.match(output, /no evaluation sets yet/);
  assert.match(output, /skipped: offline/);
});

test('the store mutations cannot be lost by moving files: without the opt-out they run, and fail when they find no suite', async (t) => {
  const { code, output } = await runTool('verify.mjs', makeTree(t, CLEAN), { ...OFFLINE, VERIFY_WITHOUT_STORE: '', TEST_POSTGRES_URL: '', REQUIRE_POSTGRES: '' });
  assert.equal(code, 1, output);
  assert.match(output, /^FAIL {2}store mutations/m);
  assert.match(output, /^SKIP {2}PostgreSQL: not tested, because TEST_POSTGRES_URL is not set/m);
});

test('the opt-out is refused for this repository and for any tree with a store', async (t) => {
  for (const root of [repoRoot, `${repoRoot}/packages/..`, makeTree(t, { ...CLEAN, 'packages/store/migrations/sqlite/0001_x.sql': '' })]) {
    const { code, output } = await runTool('verify.mjs', root, OFFLINE);
    assert.equal(code, 1, output);
    assert.match(output, /only for trees that have no store/);
    assert.doesNotMatch(output, /== typecheck/);
  }
});

test('a stage that tested nothing says SKIP and never PASS, and fails where it is required', async (t) => {
  const nowhere = { HELM: '', KUBECONFORM: '', CHART_TOOLS: '', CHART_TESTS: '', REQUIRE_CHART_TOOLS: '', TOFU: '', CLOUD_TOOLS: '', CLOUD_TESTS: '', REQUIRE_CLOUD_TOOLS: '', BROWSER_TESTS: 'elsewhere', REQUIRE_BROWSER: '' };
  const tree = makeTree(t, { ...CLEAN, 'tools/chart/x.txt': '', 'tools/clouds/x.txt': '', 'tools/browser/x.txt': '' });
  const { code, output } = await runTool('verify.mjs', tree, { ...OFFLINE, ...nowhere });
  assert.equal(code, 0, output);
  for (const stage of ['chart', 'clouds', 'browser']) {
    assert.match(output, new RegExp(`^SKIP {2}${stage}: nothing was tested \\(`, 'm'));
    assert.doesNotMatch(output, new RegExp(`^PASS {2}${stage}`, 'm'));
  }
  assert.match(output, /^PASS {2}dependency audit/m);
  const required = await runTool('verify.mjs', tree, { ...OFFLINE, ...nowhere, REQUIRE_CHART_TOOLS: '1' });
  assert.equal(required.code, 1, required.output);
  assert.match(required.output, /^FAIL {2}chart/m);
  const clouds = await runTool('verify.mjs', tree, { ...OFFLINE, ...nowhere, REQUIRE_CLOUD_TOOLS: '1' });
  assert.match(clouds.output, /^FAIL {2}clouds/m);
});

const BROKEN: [title: string, files: Tree, stage: string, detail: string][] = [
  [
    'a deliberate upward import',
    { 'packages/kernel/src/up.ts': "export { kernel } from '@ameen/store';\n" },
    'boundaries',
    'packages/kernel/src/up.ts:1',
  ],
  ['a banned word', { 'packages/kernel/src/word.ts': 'export const hotel = 1;\n' }, 'banned words', 'packages/kernel/src/word.ts:1: hotel'],
  ['a type error', { 'packages/kernel/src/bad.ts': "export const n: number = 'x';\n" }, 'typecheck', 'packages/kernel/src/bad.ts'],
  ['an oversized file', { 'packages/kernel/src/long.ts': '// line\n'.repeat(401) }, 'size', 'packages/kernel/src/long.ts'],
  [
    'a failing test',
    { 'packages/kernel/tests/b.test.mjs': "import { test } from 'node:test';\ntest('broken', () => { throw new Error('boom'); });\n" },
    'tests',
    'boom',
  ],
  ['an evaluation set that nothing can run', { 'packs/generic/evals/routing.jsonl': '{}\n' }, 'pack evaluations', 'packs/generic/evals'],
];
for (const [title, files, stage, detail] of BROKEN) {
  test(`verify fails on ${title}, at the ${stage} stage, and stops there`, async (t) => {
    const { code, output } = await verify(makeTree(t, { ...CLEAN, ...files }));
    assert.notEqual(code, 0, output);
    assert.deepEqual([...output.matchAll(/^FAIL {2}(.+?) \(/gm)].map((match) => match[1]), [stage], output);
    assert.ok(output.includes(detail), output);
    assert.equal(output.includes('PASS  dependency audit'), false);
  });
}

/** A threat model of one layer, whose one control holds everything and names the test given. */
const modelNaming = (name: string): string => JSON.stringify({
  sources: [{ name: 'a list', edition: '2026', url: 'https://lists.example/2026', opened: '2026-12-30' }],
  layers: [{ id: 'kernel', name: 'the kernel' }],
  owasp: Array.from({ length: 10 }, (_, n) => ({ id: `entry-${n}`, title: `entry ${n}` })),
  controls: [{ id: 'door', title: 'the door is locked', layer: 'kernel', stride: STRIDE, owasp: Array.from({ length: 10 }, (_, n) => `entry-${n}`), tests: [{ file: 'packages/kernel/tests/a.test.mjs', name }] }],
  open: [],
  remaining: [{ id: 'window', title: 'the window is open' }],
});

test('the threat model and the secrets are stages of verify: a control whose test is gone fails it after the tests, a planted secret before the audit, and without a history the scan says SKIP', async (t) => {
  const guarded = { ...CLEAN, 'security/threat-model.json': modelNaming('fixture test ran'), 'security/secrets-allowed.json': '[]' };
  const { code, output } = await verify(makeTree(t, guarded));
  assert.equal(code, 0, output);
  assert.deepEqual([...output.matchAll(/^(PASS|SKIP) {2}([a-z ]+?)(?:: [^\n]*)? \(\d+\.\d s\)$/gm)].map((match) => `${match[1]} ${match[2]}`), ['PASS typecheck', 'PASS console', 'PASS boundaries', 'PASS size', 'PASS tests', 'PASS threat model', 'PASS banned words', 'PASS pack evaluations', 'SKIP secrets', 'PASS dependency audit']);
  assert.match(output, /^SKIP {2}secrets: the history was not searched \(/m);
  const unshown = await verify(makeTree(t, { ...guarded, 'security/threat-model.json': modelNaming('a test nobody wrote') }));
  assert.equal(unshown.code, 1, unshown.output);
  assert.match(unshown.output, /door: packages\/kernel\/tests\/a\.test\.mjs: "a test nobody wrote" is not among the tests that ran/);
  assert.match(unshown.output, /^FAIL {2}threat model/m);
  assert.doesNotMatch(unshown.output, /== banned words/);
  // Put together here, so that this file holds no secret.
  const planted = await verify(makeTree(t, { ...guarded, 'deploy/settings.env': `TOKEN=${'gh'}${'p_'}q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5aEu0o\n` }));
  assert.equal(planted.code, 1, planted.output);
  assert.match(planted.output, /^FAIL {2}secrets/m);
  assert.doesNotMatch(planted.output, /q7Rk2ZtX9mB4/);
  assert.doesNotMatch(planted.output, /== dependency audit/);
  const required = await runTool('verify.mjs', makeTree(t, guarded), { ...OFFLINE, REQUIRE_HISTORY: '1' });
  assert.match(required.output, /^FAIL {2}secrets/m);
});

test('the test stage fails when it finds no tests', async (t) => {
  const { code, output } = await runTool('run-tests.mjs', makeTree(t, { 'packages/kernel/src/index.ts': '' }));
  assert.equal(code, 1, output);
  assert.match(output, /no test files/);
});

test('a number of workers for the tests leaves no test out, and what is no number is refused', async (t) => {
  const one = (name: string): string => `import { test } from 'node:test';\ntest('${name} ran', () => {});\n`;
  const tree = makeTree(t, { 'packages/kernel/tests/first.test.ts': one('first'), 'packages/kernel/tests/second.test.ts': one('second'), 'tools/tests/third.test.ts': one('third') });
  const { code, output } = await runTool('run-tests.mjs', tree, { TEST_WORKERS: '1' });
  assert.equal(code, 0, output);
  for (const name of ['first', 'second', 'third']) assert.match(output, new RegExp(`${name} ran`));
  assert.match(output, /pass 3/);
  for (const workers of ['0', 'two', '', '-1', '1.5']) {
    const refused = await runTool('run-tests.mjs', tree, { TEST_WORKERS: workers });
    assert.equal(refused.code, 1, workers);
    assert.match(refused.output, /TEST_WORKERS must be a whole number/);
    assert.doesNotMatch(refused.output, /first ran/);
  }
});

test('every package in the layer table builds', () => {
  const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc');
  const { status, stdout } = spawnSync(process.execPath, [tsc, '-b', repoRoot], { encoding: 'utf8' });
  assert.equal(status, 0, stdout);
  const directories = readdirSync(join(repoRoot, 'packages')).filter((name) => statSync(join(repoRoot, 'packages', name)).isDirectory());
  assert.deepEqual(directories.sort(), Object.keys(LAYERS).sort());
  const root = JSON.parse(readFileSync(join(repoRoot, 'tsconfig.json'), 'utf8')) as { references: { path: string }[] };
  for (const name of directories) {
    assert.ok(root.references.some(({ path }) => path === `packages/${name}`), `${name} is not in tsconfig.json`);
    assert.ok(existsSync(join(repoRoot, 'packages', name, 'dist/index.js')), `${name} was not emitted`);
  }
});

test('every package resolves to its source through its public entry', () => {
  for (const name of Object.keys(LAYERS)) {
    assert.match(import.meta.resolve(`@ameen/${name}`), new RegExp(`/packages/${name}/src/index\\.ts$`));
  }
});
