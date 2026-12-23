import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** Installed or generated directories: never the subject of a check. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage']);

export const repoRoot = resolve(import.meta.dirname, '../..');

/** @returns {string} the tree to work on: `--root <dir>`, or this repository */
export function rootFromArgs() {
  const { values } = parseArgs({ options: { root: { type: 'string' } } });
  return resolve(values.root ?? repoRoot);
}

/**
 * Every file below `start`, as sorted paths relative to `root` with forward slashes.
 * A missing `start` yields nothing. Symbolic links are not followed.
 * @param {string} root
 * @param {string} [start]
 * @returns {string[]}
 */
export function listFiles(root, start = '') {
  const entries = readDirectory(join(root, start));
  return entries.flatMap((entry) => {
    const path = start === '' ? entry.name : `${start}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : listFiles(root, path);
    return entry.isFile() ? [path] : [];
  });
}

/** @param {string} path */
function readDirectory(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Tests live in a `tests/` directory or are named `*.test.*`.
 * @param {string} path
 */
export function isTestFile(path) {
  return /(^|\/)tests\/|\.test\.[^./]+$/.test(path);
}

/** @param {string} path */
export function isCodeFile(path) {
  return /\.[cm]?[jt]sx?$/.test(path);
}

/**
 * Prints the outcome of a check and sets the exit code.
 * @param {string} check
 * @param {string[]} violations
 * @param {string} checked what was looked at, e.g. "12 files"
 */
export function report(check, violations, checked) {
  for (const violation of violations) console.error(violation);
  const count = violations.length;
  if (count === 0) console.log(`${check}: ${checked}, no violations`);
  else console.error(`${check}: ${count} violation${count === 1 ? '' : 's'}`);
  process.exitCode = count === 0 ? 0 : 1;
}
