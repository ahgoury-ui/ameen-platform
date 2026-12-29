/**
 * Runs every *.test.* file under packages/, apps/, packs/ and tools/ with node:test through tsx.
 * Usage: node tools/run-tests.mjs [--root <dir>]
 * TEST_WORKERS=<n> runs at most n test files at once, for a computer that has other work. It leaves no test out:
 * anything but a whole number from 1 on is refused, and without it the runner decides, as before.
 */
import { spawnSync } from 'node:child_process';
import { listFiles, rootFromArgs } from './lib/files.mjs';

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
  const { status, error } = spawnSync(
    process.execPath,
    ['--conditions=ameen-source', '--import', loader, '--test', ...(workers === undefined ? [] : [`--test-concurrency=${workers}`]), '--test-reporter=spec', ...files],
    { cwd: root, env, stdio: 'inherit' },
  );
  if (error) throw error;
  process.exitCode = status ?? 1;
}
