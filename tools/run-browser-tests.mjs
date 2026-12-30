/**
 * Runs the tests of the widget and the consoles in a real browser (docs/decisions/0102).
 * Usage: node tools/run-browser-tests.mjs [part of a file's name]…, where everything is built; npm run test:browser builds first
 *   BROWSER_PATH      the browser to use; by default Chrome, Edge or Chromium, whichever is installed
 *   REQUIRE_BROWSER   1: a machine without a browser fails, as in CI
 *   BROWSER_TESTS     elsewhere: another run has them, and this one tests nothing
 *   BROWSER_SLOWER    how many times slower the pages run, such as 6: finds a test that does not wait for what it reads
 *   BROWSER_PICTURES  a directory that gets a picture of every page that was looked at
 * Exit code 0: they passed. 1: something is wrong. 3: SKIP, nothing was tested, and why is said.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { repoRoot } from './lib/files.mjs';
import { SKIPPED, findBrowser } from './lib/find-browser.mjs';

const { positionals: wanted } = parseArgs({ options: { root: { type: 'string' } }, allowPositionals: true });
const required = process.env['REQUIRE_BROWSER'] === '1';
const elsewhere = process.env['BROWSER_TESTS'] === 'elsewhere' && !required;
const files = readdirSync(join(repoRoot, 'tools/browser')).filter((name) => name.endsWith('.browser.ts') && (wanted.length === 0 || wanted.some((part) => name.includes(part)))).map((name) => join('tools/browser', name));
const browser = elsewhere ? undefined : findBrowser();
if (files.length === 0) {
  console.error('browser: there are no such tests');
  process.exitCode = 1;
} else if (browser === undefined) {
  const why = elsewhere ? 'another run has these tests' : 'there is no Chrome, Edge or Chromium here; BROWSER_PATH names one at another place';
  console.error(`${required ? 'FAIL' : 'SKIP'}  browser: nothing was tested, because ${why}`);
  process.exitCode = required ? 1 : SKIPPED;
} else {
  console.log(`browser: ${browser}`);
  const env = { ...process.env };
  // Set when this is itself started by a test; it would make the inner run report nothing.
  delete env['NODE_TEST_CONTEXT'];
  // Each file has a server and a browser of its own: two at a time are as much as a small machine takes.
  // A server that did not start may leave something open that would keep a finished run waiting.
  const { status, error } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--test', '--test-force-exit', '--test-concurrency=2', '--test-reporter=spec', ...files], { cwd: repoRoot, env, stdio: 'inherit' });
  if (error) throw error;
  process.exitCode = status === 0 ? 0 : 1;
}
