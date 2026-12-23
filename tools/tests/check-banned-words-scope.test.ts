import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { makeTree, runTool, type Tree } from './helpers.js';

const TOOL = 'check-banned-words.mjs';
const SRC = 'packages/store/src/a.ts';

/** Industry words and claims that are only acceptable where git ignores them. */
const IGNORED: Tree = {
  'logs/app.log': 'hotel certified',
  'packages/store/debug.log': 'hotel',
  'packages/store/logs/a.txt': 'hotel',
  '.env.local': 'NAME=certified',
  'data.sqlite': 'certified',
};

function git(root: string, ...args: string[]): void {
  const { status, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
}

test('files ignored by git are not scanned; tracked and untracked files are', async (t) => {
  const files = { ...IGNORED, 'private/a.md': 'certified', '.gitignore': 'logs/\n*.log\n.env*\n*.sqlite\nprivate/\n', [SRC]: 'export {};' };
  const root = makeTree(t, files);
  git(root, 'init', '-q');
  const clean = await runTool(TOOL, root);
  assert.equal(clean.code, 0, clean.output);

  git(root, 'add', '-f', 'logs/app.log');
  const tracked = await runTool(TOOL, root);
  assert.equal(tracked.code, 1);
  assert.match(tracked.output, /logs\/app\.log:1: certified/);
});

test('an untracked file that git does not ignore is scanned', async (t) => {
  const root = makeTree(t, { 'docs/é.md': 'certified', '.gitignore': '*.log\n' });
  git(root, 'init', '-q');
  const { code, output } = await runTool(TOOL, root);
  assert.equal(code, 1);
  assert.match(output, /docs\/é\.md:1: certified/);
});

test('outside git, the usual ignored files are skipped and others are not', async (t) => {
  const clean = await runTool(TOOL, makeTree(t, { ...IGNORED, [SRC]: 'export {};' }));
  assert.equal(clean.code, 0, clean.output);
  for (const path of ['packages/store/app.txt', '.env.example']) {
    const { code, output } = await runTool(TOOL, makeTree(t, { [path]: 'certified' }));
    assert.equal(code, 1, output);
  }
});

test('ordinary English that resembles a banned term passes', async (t) => {
  const phrases = [
    'sort codes by priority',
    'doctor the payload',
    'appointment of a new approver',
    'post-quantum proof of possession',
    'a post-quantum proof',
    'const postQuantumProofOfPossession = 1;',
    'embankment bankrupt databank snowbank loaned patiently caliban',
  ];
  const { code, output } = await runTool(TOOL, makeTree(t, { [SRC]: phrases.join('\n'), 'docs/a.md': phrases.join('\n') }));
  assert.equal(code, 0, output);
});

for (const claim of ['quantum-proof', 'quantumproof', 'quantum‑proof', 'isQuantumProof', 'quantum-\nproof', 'post-quantum-proof', 'quantum-proof of course']) {
  test(`rejects the claim ${JSON.stringify(claim)}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, { 'docs/a.md': claim }));
    assert.equal(code, 1, output);
    assert.match(output, /docs\/a\.md:1: quantum-proof/);
  });
}

const JOINED: [identifier: string, term: string][] = [
  ['bankaccount', 'bank'],
  ['mybankaccounts', 'bank'],
  ['BANKID', 'bank'],
  ['hotelid', 'hotel'],
  ['HOTELID', 'hotel'],
  ['demohotel', 'hotel'],
  ['clinicname', 'clinic'],
  ['loanamount', 'loan'],
  ['patientid', 'patient'],
  ['mortgagerate', 'mortgage'],
];
for (const [identifier, term] of JOINED) {
  test(`rejects the joined identifier ${identifier}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, { [SRC]: `const ${identifier} = 1;` }));
    assert.equal(code, 1, output);
    assert.ok(output.includes(`${SRC}:1: ${term}`), output);
  });
}

test('a NUL byte does not hide a file; known binary formats are skipped', async (t) => {
  for (const extension of ['ts', 'tsx', 'js', 'mjs', 'json', 'md', 'yml', 'html', 'css', 'txt']) {
    const { code, output } = await runTool(TOOL, makeTree(t, { [`docs/a.${extension}`]: 'x\0\ncertified' }));
    assert.equal(code, 1, `${extension}: ${output}`);
  }
  const { code, output } = await runTool(TOOL, makeTree(t, { 'docs/a.png': 'certified', 'docs/a.md': 'x' }));
  assert.equal(code, 0, output);
});
