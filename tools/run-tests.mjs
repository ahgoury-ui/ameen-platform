/**
 * Runs every *.test.* file under packages/, apps/, packs/ and tools/ with node:test through tsx.
 * Usage: node tools/run-tests.mjs [--root <dir>]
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
  const { status, error } = spawnSync(
    process.execPath,
    ['--conditions=ameen-source', '--import', loader, '--test', '--test-reporter=spec', ...files],
    { cwd: root, env, stdio: 'inherit' },
  );
  if (error) throw error;
  process.exitCode = status ?? 1;
}
