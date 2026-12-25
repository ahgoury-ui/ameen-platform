/** What the boundary check refuses in the code of pack hooks. Decision 0036. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hookProblems } from '../lib/hook-code.mjs';
import { parse } from '../lib/imports.mjs';
import { makeTree, manifest, runTool } from './helpers.js';

const problems = (text: string): string[] => hookProblems(parse('packs/demo/hooks/index.ts', text)).map(({ line, problem }) => `${line}: ${problem}`);

const REFUSED: [title: string, text: string, message: RegExp][] = [
  // The world outside
  ['globalThis behind a cast', 'const g = globalThis as unknown as { process: unknown };', /globalThis/],
  ...['global', 'self', 'window', 'process', 'require', 'module', 'fetch', 'WebSocket', 'XMLHttpRequest', 'Buffer', 'console', 'navigator', 'localStorage', 'structuredClone', 'crypto'].map((name): [string, string, RegExp] => [name, `export const a = () => ${name};`, new RegExp(`may not use ${name}`)]),
  ['the environment', "export const a = process.env['HOME'];", /process/],
  ['a built-in module by a computed name', "const key = 'getBuiltin' + 'Module';\nexport const f = (g: any) => g[key]('node:fs');", /^2: .*name it computes/],
  ['a built-in module by name', "export const f = (g: any) => g['getBuiltinModule']('node:fs');", /getBuiltinModule/],
  ['a global that the file declares and does not have', 'declare const process: any;\nexport const a = process.env;', /^2: .*process/],
  ['import.meta', 'export const a = import.meta.url;', /import\.meta/],
  ['an import when it runs', "export const a = () => import('./b.js');", /at the top of the file/],
  // The clock, chance and waiting
  ...['Date', 'performance', 'Intl', 'Temporal', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'].map((name): [string, string, RegExp] => [name, `export const a = () => ${name};`, new RegExp(`may not use ${name}`)]),
  ['Date.now', 'export const a = () => Date.now();', /Date/],
  ['chance', 'export const a = () => Math.random();', /random/],
  ['chance by a text', "export const a = () => Math['random']();", /random/],
  ['chance taken out of Math', 'const { random: r } = Math;', /random|hand it on/],
  // Code made from text
  ...['eval', 'Function', 'WebAssembly', 'Reflect', 'Proxy', 'Symbol', 'SharedArrayBuffer', 'Atomics', 'WeakRef', 'FinalizationRegistry', 'Worker'].map((name): [string, string, RegExp] => [name, `export const a = () => ${name};`, new RegExp(`may not use ${name}`)]),
  ['new Function', "export const a = () => new Function('return 1')();", /Function/],
  ['eval, not called by its name', "export const a = () => (0, eval)('1');", /eval/],
  ['the constructor of a function', "export const a = () => (() => {}).constructor('return 1')();", /constructor/],
  ['the constructor by a text', "export const a = (f: any) => f['constructor'];", /constructor/],
  ['the constructor by a template', 'export const a = (f: any) => f[`constructor`];', /constructor/],
  ['the constructor by a name with an escape', 'export const a = (f: any) => f.c\\u006fnstructor;', /constructor/],
  ['the constructor taken apart', 'export const a = (f: any) => { const { constructor: c } = f; return c; };', /constructor/],
  ['the constructor put together', "export const a = (f: any) => f['con' + 'structor'];", /name it computes/],
  ['a computed name in a pattern', 'export const a = (f: any, k: string) => { const { [k]: c } = f; return c; };', /name it computes/],
  ['a prototype', 'export const a = Object.getPrototypeOf(async () => {});', /getPrototypeOf/],
  ['a descriptor', "export const a = (f: any) => Object.getOwnPropertyDescriptor(f, 'x');", /getOwnPropertyDescriptor/],
  ['the stack', 'Error.prepareStackTrace = () => 1;', /prepareStackTrace/],
  // What other code relies on
  ['a changed built-in', 'Math.max = () => 0;', /may not change Math/],
  ['a removed built-in', 'delete (JSON as any).parse;', /JSON/],
  ['a built-in handed on', 'export const a = Object.assign(Math, {});', /hand it on/],
  ['a changed prototype', 'Array.prototype.map = () => [];', /prototype/],
  // More of the platform than hooks need
  ['files through the packs package', "import { readPackFiles } from '@ameen/packs';", /readPackFiles/],
  ['the crypto registry', "import { cryptoRegistry as c } from '@ameen/kernel';", /cryptoRegistry/],
  ['all of the kernel', "import * as kernel from '@ameen/kernel';", /by name only/],
  ['the kernel passed on', "export * from '@ameen/kernel';", /pass on/],
];

for (const [title, text, message] of REFUSED) {
  test(`a hook is refused with ${title}`, () => {
    const found = problems(text);
    assert.ok(found.some((line) => message.test(line)), found.join('\n') || 'nothing was found');
  });
}

test('what hooks are for is accepted', () => {
  assert.deepEqual(problems(`
    import type { JsonObject, SecretsPort } from '@ameen/kernel';
    import { ErrorCodes, PlatformError, type Clock } from '@ameen/kernel';
    import { patternProblem, type PackHook } from '@ameen/packs';
    import { other } from './other.js';
    interface Date { readonly process: string }
    type Fetch = typeof globalThis.fetch;
    const process = (name: string): string => name.trim();
    export const read = (args: JsonObject, name: string): unknown => Object.entries(args).find(([key]) => key === name)?.[1];
    export const hook: PackHook = async (_scope, { args }) => {
      const numbers = [args['a'], args['b']].map(Number).filter(Number.isFinite);
      const seen = new Map(numbers.map((value, index) => [index, Math.round(value)] as const));
      if (numbers.length > 2) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, process(' x '));
      return { fetch: seen.size, text: JSON.stringify([...seen.values()]), first: numbers[0] ?? null, ok: new RegExp('a', 'iu').test('a') && patternProblem('a') === undefined && other instanceof Error };
    };
  `), []);
});

test('the boundary check applies this to hooks and to the hook map, and not to the tests of a pack', async (t) => {
  const run = (path: string) => runTool('check-boundaries.mjs', makeTree(t, { 'packages/kernel/package.json': manifest('kernel'), [path]: '\nexport const a = () => Date.now();' }));
  for (const path of ['packs/bank/hooks/a.ts', 'packs/hooks.ts']) {
    const { code, output } = await run(path);
    assert.equal(code, 1, output);
    assert.ok(output.includes(`${path}:2: a hook may not use Date`), output);
  }
  assert.equal((await run('packs/bank/tests/a.test.ts')).code, 0);
});
