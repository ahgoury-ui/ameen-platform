import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INTRA_LAYER, LAYERS, mayDependOn } from '../lib/layers.mjs';
import { makeTree, manifest, repoRoot, runTool, type Tree } from './helpers.js';

const TOOL = 'check-boundaries.mjs';

/** Manifests for every package a case uses, so that only the case itself can be at fault. */
function withManifests(files: Tree): Tree {
  const names = new Set(Object.keys(files).flatMap((path) => /^packages\/([^/]+)\//.exec(path)?.[1] ?? []));
  const manifests = [...names].map((name) => [`packages/${name}/package.json`, manifest(name)]);
  return { 'packages/kernel/package.json': manifest('kernel'), ...Object.fromEntries(manifests), ...files };
}

const REJECTED: [title: string, files: Tree, where: string][] = [
  ['upward static import', { 'packages/kernel/src/a.ts': "\nimport { x } from '@ameen/store';\n" }, 'packages/kernel/src/a.ts:2'],
  ['upward type-only import', { 'packages/store/src/a.ts': "import type { X } from '@ameen/server';" }, 'packages/store/src/a.ts:1'],
  ['upward inline import type', { 'packages/store/src/a.ts': "export type X = import('@ameen/server').X;" }, 'packages/store/src/a.ts:1'],
  ['upward re-export', { 'packages/trust/src/a.ts': "export * from '@ameen/evals';" }, 'packages/trust/src/a.ts:1'],
  ['upward dynamic import', { 'packages/policy/src/a.ts': "\n\nawait import('@ameen/agent-runtime');" }, 'packages/policy/src/a.ts:3'],
  ['upward dynamic import in a plain template', { 'packages/policy/src/a.ts': 'await import(`@ameen/server`);' }, 'packages/policy/src/a.ts:1'],
  ['upward require', { 'packages/policy/src/a.js': "require('@ameen/channels');" }, 'packages/policy/src/a.js:1'],
  ['upward import-equals', { 'packages/policy/src/a.ts': "import c = require('@ameen/channels');" }, 'packages/policy/src/a.ts:1'],
  ['upward import from a .tsx file', { 'packages/policy/src/a.tsx': "import '@ameen/channels';" }, 'packages/policy/src/a.tsx:1'],
  ['upward import from a .mts file', { 'packages/policy/src/a.mts': "import '@ameen/channels';" }, 'packages/policy/src/a.mts:1'],
  ['upward import from a .mjs file', { 'packages/policy/src/a.mjs': "import '@ameen/channels';" }, 'packages/policy/src/a.mjs:1'],
  ['upward import from a test', { 'packages/store/tests/a.test.ts': "import '@ameen/trust';" }, 'packages/store/tests/a.test.ts:1'],
  ['same-layer import of storage by trust', { 'packages/trust/src/a.ts': "import '@ameen/store';" }, 'packages/trust/src/a.ts:1'],
  ['same-layer import of trust by policy', { 'packages/policy/src/a.ts': "import '@ameen/trust';" }, 'packages/policy/src/a.ts:1'],
  ['same-layer import of the runtime by evals', { 'packages/evals/src/a.ts': "import '@ameen/agent-runtime';" }, 'packages/evals/src/a.ts:1'],
  ['import of the composition root by channels', { 'packages/channels/src/a.ts': "import '@ameen/server';" }, 'packages/channels/src/a.ts:1'],
  ['same-layer import outside the allowed order', { 'packages/policy/src/a.ts': "import '@ameen/identity';" }, 'packages/policy/src/a.ts:1'],
  ['same-layer import between gateways', { 'packages/action-gateway/src/a.ts': "import '@ameen/model-gateway';" }, 'packages/action-gateway/src/a.ts:1'],
  ['a hook using Node.js', { 'packs/bank/hooks/index.ts': "import { readFileSync } from 'node:fs';" }, 'packs/bank/hooks/index.ts:1'],
  ['a hook using an npm package', { 'packs/bank/hooks/index.ts': "import pg from 'pg';" }, 'packs/bank/hooks/index.ts:1'],
  ['a hook using a higher package', { 'packs/bank/hooks/index.ts': "import '@ameen/action-gateway';" }, 'packs/bank/hooks/index.ts:1'],
  ['a hook reading a file of the pack as code', { 'packs/bank/hooks/index.ts': "import table from '../data/table.json';" }, 'packs/bank/hooks/index.ts:1'],
  ['a hook reaching another pack', { 'packs/bank/hooks/index.ts': "import '../../generic/hooks/index.js';" }, 'packs/bank/hooks/index.ts:1'],
  ['a hook loading a module by a computed name', { 'packs/bank/hooks/a.ts': "\nexport const load = (name: string) => import(name);" }, 'packs/bank/hooks/a.ts:2'],
  ['a hook using node:crypto', { 'packs/bank/hooks/a.ts': "import 'node:crypto';" }, 'packs/bank/hooks/a.ts:1'],
  ['node:crypto in a test of a pack', { 'packs/bank/tests/a.test.ts': "import 'node:crypto';" }, 'packs/bank/tests/a.test.ts:1'],
  ['the hook map importing past the entry of a pack', { 'packs/hooks.ts': "import './bank/hooks/other.js';" }, 'packs/hooks.ts:1'],
  ['the hook map importing Node.js', { 'packs/hooks.ts': "import 'node:fs';" }, 'packs/hooks.ts:1'],
  ['another file beside the hook map', { 'packs/other.ts': 'export {};' }, 'packs/other.ts:0'],
  ['unknown package', { 'packages/server/src/a.ts': "import '@ameen/nonsense';" }, 'packages/server/src/a.ts:1'],
  ['deep import', { 'packages/store/src/a.ts': "import '@ameen/kernel/src/x.js';" }, 'packages/store/src/a.ts:1'],
  ['relative import leaving the package', { 'packages/store/src/a.ts': "import '../../kernel/src/index.js';" }, 'packages/store/src/a.ts:1'],
  ['node:crypto outside kernel', { 'packages/trust/src/a.ts': "import { createHash } from 'node:crypto';" }, 'packages/trust/src/a.ts:1'],
  ['bare crypto outside kernel', { 'packages/trust/src/a.ts': "import { createHash } from 'crypto';" }, 'packages/trust/src/a.ts:1'],
  ['node:crypto in kernel outside its crypto directory', { 'packages/kernel/src/a.ts': "import 'node:crypto';" }, 'packages/kernel/src/a.ts:1'],
  ['node:crypto in a test', { 'packages/trust/tests/a.test.ts': "import 'node:crypto';" }, 'packages/trust/tests/a.test.ts:1'],
  ['node:crypto through getBuiltinModule', { 'packages/trust/src/a.ts': "process.getBuiltinModule('node:crypto');" }, 'packages/trust/src/a.ts:1'],
  ['express outside server and channels', { 'packages/control-plane/src/a.ts': "import express from 'express';" }, 'packages/control-plane/src/a.ts:1'],
  ['an app importing past the public entry', { 'apps/widget/src/a.ts': "import '@ameen/kernel/src/x.js';" }, 'apps/widget/src/a.ts:1'],
  ['an app reaching into a package by path', { 'apps/widget/src/a.ts': "import '../../../packages/kernel/src/x.js';" }, 'apps/widget/src/a.ts:1'],
  ['a package directory missing from the layer table', { 'packages/extra/src/a.ts': 'export {};' }, 'packages/extra:0'],
  [
    'constructing a concrete adapter outside server',
    { 'packages/agent-runtime/src/a.ts': "import { SqliteStore as S } from '@ameen/store';\nnew S();" },
    'packages/agent-runtime/src/a.ts:2',
  ],
  [
    'constructing a concrete adapter through a namespace',
    { 'packages/agent-runtime/src/a.ts': "import * as s from '@ameen/store';\nnew s.MemoryAdapter();" },
    'packages/agent-runtime/src/a.ts:2',
  ],
  [
    'manifest dependency on a higher layer',
    { 'packages/kernel/package.json': manifest('kernel', { dependencies: { '@ameen/store': '0.0.0' } }) },
    'packages/kernel/package.json:5',
  ],
  [
    'manifest development dependency on a higher layer',
    { 'packages/kernel/package.json': manifest('kernel', { devDependencies: { '@ameen/store': '0.0.0' } }) },
    'packages/kernel/package.json:5',
  ],
  [
    'manifest dependency on express outside server and channels',
    { 'packages/store/package.json': manifest('store', { dependencies: { express: '5.0.0' } }) },
    'packages/store/package.json:5',
  ],
  ['manifest name that does not match its directory', { 'packages/store/package.json': manifest('server') }, 'packages/store/package.json:2'],
  [
    'project reference to a higher layer',
    { 'packages/kernel/tsconfig.json': '{\n  // comment\n  "references": [{ "path": "../store" }]\n}' },
    'packages/kernel/tsconfig.json:3',
  ],
];

for (const [title, files, where] of REJECTED) {
  test(`rejects ${title}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, withManifests(files)));
    assert.equal(code, 1, output);
    assert.ok(output.includes(`${where}: `), output);
    assert.match(output, /: 1 violation/);
  });
}

test('accepts every permitted form together', async (t) => {
  const root = makeTree(
    t,
    withManifests({
      'packages/kernel/src/crypto/hash.ts': "import 'node:crypto';",
      'packages/kernel/src/a.ts': "import './crypto/hash.js';\nimport 'node:async_hooks';",
      'packages/kernel/src/text.ts': "// import '@ameen/server';\nexport const s = \"import '@ameen/server'\";",
      'packages/trust/src/a.ts': "import '@ameen/kernel';",
      'packages/evals/src/a.ts': "import '@ameen/kernel';",
      'packages/evals/tests/a.test.ts': "import { MemoryStore } from '@ameen/store';\nimport '../src/a.js';\nnew MemoryStore();",
      'packages/policy/src/a.ts': "import { PolicyError } from '@ameen/kernel';\nnew PolicyError();",
      'packages/channels/src/a.ts': "import express from 'express';",
      'packages/server/package.json': manifest('server', { dependencies: { express: '5.0.0', '@ameen/store': '0.0.0' } }),
      'packages/server/src/a.ts': "import { SqliteStore } from '@ameen/store';\nimport 'express';\nimport '@ameen/channels';\nimport '@ameen/control-plane';\nnew SqliteStore();",
      'packages/server/dist/a.js': "import 'node:crypto';",
      'apps/widget/src/a.ts': "import '@ameen/kernel';\nimport './b.js';",
      'packs/hooks.ts': "import type { HookModules } from '@ameen/packs';\nimport { HOOKS } from './bank/hooks/index.js';",
      'packs/bank/hooks/index.ts': "import type { PackHook } from '@ameen/packs';\nimport { PlatformError } from '@ameen/kernel';\nimport './sums.js';",
      'packs/bank/tests/a.test.ts': "import 'node:fs';\nimport { MemoryStore } from '@ameen/store';\nimport '../hooks/index.js';\nnew MemoryStore();",
    }),
  );
  const { code, output } = await runTool(TOOL, root);
  assert.equal(code, 0, output);
});

test('refuses to pass a tree that has no packages', async (t) => {
  const { code } = await runTool(TOOL, makeTree(t, { 'README.md': 'empty' }));
  assert.notEqual(code, 0);
});

test('the composition root is the only same-layer exception', () => {
  assert.deepEqual({ ...INTRA_LAYER }, { server: ['channels', 'control-plane'] });
});

test('the dependency table is acyclic and matches the architecture layers', () => {
  assert.deepEqual({ ...LAYERS }, {
    kernel: 1,
    store: 2, trust: 2, policy: 2, identity: 2, packs: 2,
    'model-gateway': 3, 'action-gateway': 3, knowledge: 3,
    'agent-runtime': 4, evals: 4,
    channels: 5, 'control-plane': 5, server: 5,
  });
  const names = Object.keys(LAYERS);
  for (const [from, targets] of Object.entries(INTRA_LAYER)) {
    for (const to of targets) assert.equal(LAYERS[from], LAYERS[to], `${from} -> ${to} crosses layers`);
  }
  const reaches = (from: string, goal: string, seen = new Set<string>()): boolean =>
    names.some((next) => {
      if (!mayDependOn(from, next) || seen.has(next)) return false;
      seen.add(next);
      return next === goal || reaches(next, goal, seen);
    });
  for (const name of names) assert.equal(reaches(name, name), false, `${name} is part of a cycle`);
});

test('the repository itself passes', async () => {
  const { code, output } = await runTool(TOOL, repoRoot);
  assert.equal(code, 0, output);
});
