import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** Installed or generated directories: never the subject of a check. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage']);

/** What .gitignore excludes, for trees that are not under git. */
const IGNORED_FILES = /(^|\/)(logs\/|\.env$|\.env\.(?!example$)|[^/]+\.log$|[^/]+\.sqlite(-[^/]*)?$|[^/]+\.tsbuildinfo$)/;

export const repoRoot = resolve(import.meta.dirname, '../..');

/**
 * @param {readonly string[]} [others] further options with a value that the tool reads itself
 * @param {readonly string[]} [flags] further options without a value
 * @returns {string} the tree to work on: `--root <dir>`, or this repository
 */
export function rootFromArgs(others = [], flags = []) {
  const known = ['root', ...others].map((name) => /** @type {const} */ ([name, { type: 'string' }]));
  const plain = flags.map((name) => /** @type {const} */ ([name, { type: 'boolean' }]));
  const values = /** @type {Record<string, unknown>} */ (parseArgs({ options: Object.fromEntries([...known, ...plain]) }).values);
  const root = values['root'];
  return resolve(typeof root === 'string' ? root : repoRoot);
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

/**
 * Every file that belongs to the repository: tracked, or new and not ignored by git.
 * Without git, every file except the kinds .gitignore excludes.
 * @param {string} root
 * @returns {string[]}
 */
export function listRepositoryFiles(root) {
  return listGitFiles(root) ?? listFiles(root).filter((path) => !IGNORED_FILES.test(path));
}

/**
 * @param {string} root
 * @returns {string[] | undefined} undefined when root is not a work tree that git can read
 */
function listGitFiles(root) {
  if (!existsSync(join(root, '.git'))) return undefined;
  // Inside a git hook these variables name another repository or index.
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  const { status, stdout } = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status !== 0) return undefined;
  const paths = [...new Set(stdout.split('\0'))].filter((path) => path !== '');
  // A tracked file may have been deleted, and an entry may be a link or a nested repository.
  return paths.filter((path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()).sort();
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
