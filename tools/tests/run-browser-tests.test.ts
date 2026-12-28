/** Where the browser tests cannot run, that is said and is no success, and where they must run it is a failure. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './server-helpers.js';

const run = (env: Record<string, string>, ...args: string[]): { readonly status: number | null; readonly said: string } => {
  // No program is found in an empty environment, so none of the browsers of this machine is.
  const kept = Object.fromEntries(['SYSTEMROOT', 'TEMP', 'TMP', 'HOME'].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name] as string]])));
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, 'tools/run-browser-tests.mjs'), ...args], { encoding: 'utf8', env: { ...kept, ...env } });
  return { status, said: `${stdout}${stderr}` };
};

test('without a browser nothing is tested, which is said and has an exit code of its own', { skip: process.platform === 'darwin' ? 'a Mac has its browsers at a fixed place' : false }, () => {
  const { status, said } = run({});
  assert.equal(status, 3, said);
  assert.match(said, /^SKIP {2}browser: nothing was tested, because there is no Chrome/m);
  const required = run({ REQUIRE_BROWSER: '1' });
  assert.equal(required.status, 1, required.said);
  assert.match(required.said, /^FAIL {2}browser: nothing was tested/m);
});

test('a run that leaves them to another one says so, and a browser that is named and not there is an error', () => {
  const { status, said } = run({ BROWSER_TESTS: 'elsewhere' });
  assert.equal(status, 3, said);
  assert.match(said, /^SKIP {2}browser: nothing was tested, because another run has these tests/m);
  assert.equal(run({ BROWSER_PATH: join(ROOT, 'no-browser') }).status, 1);
  assert.equal(run({}, 'no-such-test').status, 1);
});
