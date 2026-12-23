import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTree, repoRoot, runTool } from './helpers.js';

const TOOL = 'check-size.mjs';
const lines = (count: number): string => '// line\n'.repeat(count);
/** A function that spans exactly `count` lines. */
const body = (head: string, count: number, tail = '}'): string => `${head}\n${'  // line\n'.repeat(count - 2)}${tail}\n`;

test('accepts a file of 400 lines and rejects one of 401', async (t) => {
  const ok = await runTool(TOOL, makeTree(t, { 'packages/store/src/a.ts': lines(400) }));
  assert.equal(ok.code, 0, ok.output);
  const long = await runTool(TOOL, makeTree(t, { 'packages/store/src/a.ts': lines(401) }));
  assert.equal(long.code, 1);
  assert.match(long.output, /packages\/store\/src\/a\.ts:1: file has 401 lines/);
});

test('accepts a function of 60 lines, ignoring its doc comment', async (t) => {
  const { code, output } = await runTool(TOOL, makeTree(t, { 'tools/a.mjs': `/**\n * Doc.\n */\n${body('function f() {', 60)}` }));
  assert.equal(code, 0, output);
});

const FORMS: [title: string, source: string, name: string][] = [
  ['declaration', body('function big() {', 61), 'big'],
  ['arrow function', body('const big = () => {', 61, '};'), 'big'],
  ['method', `class C {\n${body('big() {', 61)}}\n`, 'big'],
  ['constructor', `class C {\n${body('constructor() {', 61)}}\n`, 'constructor'],
];
for (const [title, source, name] of FORMS) {
  test(`rejects a ${title} of 61 lines`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, { 'apps/console/src/a.ts': source }));
    assert.equal(code, 1, output);
    assert.match(output, new RegExp(`apps/console/src/a\\.ts:\\d+: function ${name} has 61 lines`));
  });
}

test('test files are held to the file limit but not the function limit', async (t) => {
  const long = body('function big() {', 61);
  const ok = await runTool(TOOL, makeTree(t, { 'packages/store/tests/a.test.ts': long }));
  assert.equal(ok.code, 0, ok.output);
  const tooLong = await runTool(TOOL, makeTree(t, { 'packages/store/tests/a.test.ts': lines(401) }));
  assert.equal(tooLong.code, 1);
});

test('the repository itself passes', async () => {
  const { code, output } = await runTool(TOOL, repoRoot);
  assert.equal(code, 0, output);
});
