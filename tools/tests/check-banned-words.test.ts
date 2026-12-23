import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTree, repoRoot, runTool, type Tree } from './helpers.js';

const TOOL = 'check-banned-words.mjs';
const SRC = 'packages/store/src/a.ts';

const REJECTED: [title: string, files: Tree, expected: string][] = [
  ['an industry word', { [SRC]: '\n// the Hotel lobby' }, `${SRC}:2: hotel`],
  ['a plural', { [SRC]: '// all clinics' }, `${SRC}:1: clinic`],
  ['a word inside a camelCase identifier', { [SRC]: 'const myBankName = 1;' }, `${SRC}:1: bank`],
  ['a word inside a snake_case identifier', { [SRC]: 'const max_loan_2 = 1;' }, `${SRC}:1: loan`],
  ['an acronym prefix', { [SRC]: 'class IBANParser {}' }, `${SRC}:1: iban`],
  ['a compound term split by case', { [SRC]: 'const roomBooking = 1;' }, `${SRC}:1: room booking`],
  ['a word in a non-code file', { 'packages/store/README.md': 'For your patient.' }, 'packages/store/README.md:1: patient'],
  ['a word in a file name', { 'packages/store/src/hotelRates.ts': 'export {};' }, 'packages/store/src/hotelRates.ts:0: hotel'],
  ['a word in a directory name', { 'packages/store/src/bank/a.ts': 'export {};' }, 'packages/store/src/bank:0: bank'],
  ['quantum-proof', { 'docs/a.md': 'x\n\nIt is Quantum-Proof.' }, 'docs/a.md:3: quantum-proof'],
  ['quantum proof as two words', { 'README.md': 'quantum proof' }, 'README.md:1: quantum-proof'],
  ['unhackable', { 'apps/widget/src/a.tsx': '<p>Unhackable</p>' }, 'apps/widget/src/a.tsx:1: unhackable'],
  ['fully compliant', { 'packs/bank/pack.json': '{"a":"fully compliant"}' }, 'packs/bank/pack.json:1: fully compliant'],
  ['fully compliant across a line break', { 'docs/a.md': 'x\nfully\ncompliant' }, 'docs/a.md:2: fully compliant'],
  ['certified', { 'deploy/helm/README.md': 'ISO certified' }, 'deploy/helm/README.md:1: certified'],
  ['forbidden claims in tests too', { 'packages/store/tests/a.test.ts': '// certified' }, 'packages/store/tests/a.test.ts:1: certified'],
];

for (const [title, files, expected] of REJECTED) {
  test(`rejects ${title}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, { 'packages/kernel/src/index.ts': 'export {};', ...files }));
    assert.equal(code, 1, output);
    assert.ok(output.includes(expected), output);
  });
}

test('industry words are allowed in package tests, packs, apps and docs', async (t) => {
  const root = makeTree(t, {
    'packages/store/tests/bank.test.ts': "const tenant = 'demo-bank';",
    'packages/store/src/a.test.ts': "const tenant = 'demo-hotel';",
    'packs/bank/pack.json': '{"id":"bank","word":"loan"}',
    'apps/console/src/a.ts': '// clinic',
    'docs/guides/a.md': 'A hotel guide.',
  });
  const { code, output } = await runTool(TOOL, root);
  assert.equal(code, 0, output);
});

test('ordinary engine vocabulary is not mistaken for an industry word', async (t) => {
  const root = makeTree(t, {
    [SRC]: 'account balance transfer reservation customer action amount guest checkout suite diagnostics embankment patiently payment card',
  });
  const { code, output } = await runTool(TOOL, root);
  assert.equal(code, 0, output);
});

test('the plan, generated output and installed packages are not scanned', async (t) => {
  const root = makeTree(t, {
    'packages/store/src/a.ts': 'export {};',
    'packages/store/dist/a.js': '// bank certified',
    'node_modules/x/README.md': 'certified',
    'docs/plan/a.md': 'certified',
  });
  const { code, output } = await runTool(TOOL, root);
  assert.equal(code, 0, output);
});

test('the repository itself passes', async () => {
  const { code, output } = await runTool(TOOL, repoRoot);
  assert.equal(code, 0, output);
});
