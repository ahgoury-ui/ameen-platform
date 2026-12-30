/**
 * Runs every *.test.* file under packages/, apps/, packs/ and tools/ with node:test through tsx.
 * Usage: node tools/run-tests.mjs [--root <dir>]
 * TEST_WORKERS=<n> runs at most n test files at once, for a computer that has other work. It leaves no test out:
 * anything but a whole number from 1 on is refused, and without it the runner decides, as before.
 * What became of each test is also written to dist/test-results.jsonl of the tree, for the checks that read it
 * (tools/lib/test-results.mjs). The file is begun anew by every run and ended with the status of the run.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listFiles, rootFromArgs } from './lib/files.mjs';
import { RESULTS_FILE } from './lib/test-results.mjs';

const TEST_DIRECTORIES = ['packages', 'apps', 'packs', 'tools'];

const root = rootFromArgs();
const files = TEST_DIRECTORIES.flatMap((directory) => listFiles(root, directory)).filter((path) =>
  /\.test\.[cm]?[jt]sx?$/.test(path),
);

if (files.length === 0) {
  console.error('tests: no test files found');
  process.exitCode = 1;
} else {
  const env = { ...process.env };
  // Set when these tests are themselves started by a test; it would make the inner run report nothing.
  delete env['NODE_TEST_CONTEXT'];
  const loader = import.meta.resolve('tsx');
  const workers = env['TEST_WORKERS'];
  if (workers !== undefined && !/^[1-9]\d{0,2}$/.test(workers)) {
    console.error('tests: TEST_WORKERS must be a whole number from 1 on');
    process.exit(1);
  }
  const results = join(root, RESULTS_FILE);
  // Results of an earlier run must not be read as those of this one, should this one write none.
  rmSync(results, { force: true });
  mkdirSync(dirname(results), { recursive: true });
  const reporters = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${import.meta.resolve('./lib/test-results.mjs')}`, `--test-reporter-destination=${results}`];
  const { status, error } = spawnSync(
    process.execPath,
    ['--conditions=ameen-source', '--import', loader, '--test', ...(workers === undefined ? [] : [`--test-concurrency=${workers}`]), ...reporters, ...files],
    { cwd: root, env, stdio: 'inherit' },
  );
  if (error) throw error;
  appendFileSync(results, `${JSON.stringify({ ended: new Date().toISOString(), status: status ?? 1, files: files.length })}\n`);
  process.exitCode = status ?? 1;
}
