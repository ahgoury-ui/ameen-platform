import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTree, manifest, runTool } from './helpers.js';

const TOOL = 'check-boundaries.mjs';

/** One source file in the trust package, plus the manifests it needs. */
const tree = (source: string, path = 'packages/trust/src/a.ts') => ({
  'packages/kernel/package.json': manifest('kernel'),
  'packages/trust/package.json': manifest('trust'),
  [path]: source,
});

const GLOBAL_CRYPTO: [title: string, source: string][] = [
  ['a bare call', 'crypto.randomUUID();'],
  ['subtle', "await crypto.subtle.digest('SHA-256', data);"],
  ['an alias', 'const c = crypto;'],
  ['a shorthand property', 'const deps = { crypto };'],
  ['an export', 'export { crypto };'],
  ['globalThis', 'globalThis.crypto.randomUUID();'],
  ['globalThis with optional chaining', 'globalThis?.crypto.randomUUID();'],
  ['global', 'global.crypto.randomUUID();'],
  ['self', 'self.crypto.randomUUID();'],
  ['window', 'window.crypto.randomUUID();'],
  ['a string key', "globalThis['crypto'].randomUUID();"],
  ['a cast', '(globalThis as any).crypto.randomUUID();'],
  ['destructuring', 'const { crypto: c } = globalThis;'],
  ['destructuring under the same name', 'const { crypto } = globalThis;'],
  ['destructuring assignment', 'let c; ({ crypto: c } = globalThis);'],
  ['an ambient declaration', 'declare const crypto: any; crypto.randomUUID();'],
  ['use outside the scope of a local', 'function f(crypto: any) { return crypto; }\nf(1); crypto.randomUUID();'],
];
for (const [title, source] of GLOBAL_CRYPTO) {
  test(`rejects the global crypto object through ${title}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, tree(source)));
    assert.equal(code, 1, output);
    assert.match(output, /packages\/trust\/src\/a\.ts:\d+: only packages\/kernel\/src\/crypto\/ may use the global crypto object/);
    assert.match(output, /: 1 violation/);
  });
}

test('accepts names spelled crypto that are not the global', async (t) => {
  const sources = [
    "import { crypto } from '@ameen/kernel';\ncrypto.hash();\nexport { crypto };\nconst deps = { crypto };",
    "export { crypto } from '@ameen/kernel';",
    "import * as crypto from '@ameen/kernel';\ncrypto.hash();",
    'export function f(crypto: { hash(): void }) { crypto.hash(); return () => crypto; }',
    'const crypto = make();\ncrypto.hash();\nexport {};',
    "obj.crypto.hash(); obj['crypto']; const o = { crypto: 1 }; const { crypto: c } = obj; export {};",
    'const self = obj; self.crypto.hash(); export {};',
    'interface Kernel { crypto: string }\nclass K { crypto = 1; get() { return this.crypto; } }\nexport {};',
    "// crypto.randomUUID()\nexport const s = 'crypto';",
  ];
  const files = Object.fromEntries(sources.map((source, index) => [`packages/trust/src/f${index}.ts`, source]));
  const kernel = { 'packages/kernel/src/crypto/a.ts': 'crypto.randomUUID(); globalThis.crypto.randomUUID();' };
  const { code, output } = await runTool(TOOL, makeTree(t, { ...tree('export {};'), ...files, ...kernel }));
  assert.equal(code, 0, output);
});

const LOADERS: [title: string, source: string][] = [
  ['importing createRequire', "import { createRequire } from 'node:module';"],
  ['importing createRequire under another name', "import { createRequire as c } from 'node:module';"],
  ['createRequire through a namespace', "import * as m from 'node:module'; m.createRequire('x');"],
  ['createRequire through a string key', "m['createRequire']('x');"],
  ['module.require', "module.require('x');"],
  ['module.require through a string key', "module['require']('x');"],
  ['destructuring module.require', 'const { require: r } = module;'],
  ['process.getBuiltinModule', "process.getBuiltinModule('fs');"],
  ['getBuiltinModule through a string key', "process['getBuiltinModule']('fs');"],
  ['destructuring getBuiltinModule', 'const { getBuiltinModule: g } = process;'],
  ['destructuring getBuiltinModule by string key', "const { 'getBuiltinModule': g } = process;"],
  ['importing getBuiltinModule', "import { getBuiltinModule } from 'node:process';"],
  ['a parenthesised require', "(require)('x');"],
  ['an alias of require', 'const r = require;'],
];
for (const directory of ['packages/trust', 'apps/console']) {
  for (const [title, source] of LOADERS) {
    test(`rejects ${title} in ${directory}`, async (t) => {
      const { code, output } = await runTool(TOOL, makeTree(t, tree(source, `${directory}/src/a.ts`)));
      assert.equal(code, 1, output);
      assert.match(output, new RegExp(`${directory}/src/a\\.ts:1: indirect module loader`));
    });
  }
}

const COMMENTS: [title: string, path: string, source: string, line: number][] = [
  ['a reference path leaving the package', 'packages/trust/src/a.ts', '/// <reference path="../../server/src/a.ts" />', 1],
  ['a reference to the types of a higher layer', 'packages/trust/src/a.ts', '/// <reference types="@ameen/server" />', 1],
  ['a JSDoc import type', 'packages/trust/src/a.mjs', "\n/** @type {import('@ameen/server').X} */\nexport let x;", 2],
  ['a JSDoc import type in a parameter', 'packages/trust/src/a.js', "/**\n * @param {import('@ameen/server').X} x\n */\nexport function f(x) {}", 2],
  ['a JSDoc import type on a nested node', 'packages/trust/src/a.js', "export function f() {\n  /** @type {import('../../server/src/a.js').X} */\n  let x;\n}", 2],
  ['a JSDoc typedef at the end of a file', 'packages/trust/src/a.js', "export {};\n/** @typedef {import('@ameen/server').X} X */\n", 2],
  ['a JSDoc @import tag', 'packages/trust/src/a.js', "/** @import { X } from '@ameen/server' */\nexport {};", 1],
];
for (const [title, path, source, line] of COMMENTS) {
  test(`rejects ${title}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, tree(source, path)));
    assert.equal(code, 1, output);
    assert.ok(output.includes(`${path}:${line}: `), output);
    assert.match(output, /: 1 violation/);
  });
}

test('accepts references and JSDoc imports that obey the rules', async (t) => {
  const files = {
    ...tree('/// <reference path="env.d.ts" />\n/// <reference path="../src/b.ts" />\nexport {};'),
    'packages/trust/src/b.js': "/** @import { X } from '@ameen/kernel' */\n/** @type {import('./c.js').Y} */\nexport let y;",
    'packages/trust/src/c.ts': "const policy = { require: 1 }; policy.require; export {};",
  };
  const { code, output } = await runTool(TOOL, makeTree(t, files));
  assert.equal(code, 0, output);
});

const WEB_CRYPTO = 'crypto.randomUUID();\nwindow.crypto.getRandomValues(new Uint8Array(16));';

for (const app of ['widget', 'console']) {
  test(`accepts the browser's global crypto object in apps/${app}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, tree(WEB_CRYPTO, `apps/${app}/src/a.ts`)));
    assert.equal(code, 0, output);
  });

  for (const specifier of ['node:crypto', 'crypto']) {
    test(`rejects importing ${specifier} in apps/${app}`, async (t) => {
      const { code, output } = await runTool(TOOL, makeTree(t, tree(`import '${specifier}';`, `apps/${app}/src/a.ts`)));
      assert.equal(code, 1, output);
      assert.match(output, new RegExp(`apps/${app}/src/a\\.ts:1: only packages/kernel/src/crypto/ may import node:crypto`));
    });
  }
}

for (const path of ['packages/kernel/src/a.ts', 'packages/trust/tests/a.test.ts', 'packs/generic/hooks/a.ts']) {
  test(`rejects the global crypto object in ${path}`, async (t) => {
    const { code, output } = await runTool(TOOL, makeTree(t, tree(WEB_CRYPTO, path)));
    assert.equal(code, 1, output);
    assert.ok(output.includes(`${path}:1: only packages/kernel/src/crypto/ may use the global crypto object`), output);
    assert.match(output, /: 2 violations/);
  });
}
