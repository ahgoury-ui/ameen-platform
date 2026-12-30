/**
 * The two places the secret scan reads: the files of the tree as they are, and every line that any
 * commit of the history added. Git is asked for the history; nothing is fetched and nothing is changed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { listRepositoryFiles } from './files.mjs';
import { secretsIn } from './secret-rules.mjs';

/** @typedef {{ rule: string, file: string, secret: string, where: string }} Found */

/** Git without what a hook or a caller set for another repository. */
function gitEnv() {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  return env;
}

/**
 * @param {string} root
 * @returns {Found[]} what the files hold now; files that are not text are passed over
 */
export function scanTree(root) {
  /** @type {Found[]} */
  const found = [];
  for (const file of listRepositoryFiles(root)) {
    let text;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue;
    text.split('\n').forEach((line, index) => {
      for (const { rule, secret } of secretsIn(line)) found.push({ rule, file, secret, where: `line ${index + 1}` });
    });
  }
  return found;
}

/**
 * How much of the history is here: `whole`, `shallow` (only the last commits were fetched), or `none`.
 * @param {string} root
 * @returns {'whole' | 'shallow' | 'none'}
 */
export function historyOf(root) {
  if (!existsSync(join(root, '.git'))) return 'none';
  const asked = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, env: gitEnv(), encoding: 'utf8' });
  if (asked.status !== 0) return 'none';
  if (asked.stdout.trim() !== 'false') return 'shallow';
  // A repository without a commit has no history to search, and is whole.
  return 'whole';
}

/**
 * The path a line `+++ b/…` names; git writes one with unusual characters in quotes.
 * @param {string} line
 * @returns {string | undefined}
 */
function pathOf(line) {
  const named = line.slice(4);
  if (named === '/dev/null') return undefined;
  const plain = named.startsWith('"') ? /** @type {string} */ (JSON.parse(named.replace(/\\(\d{3})/g, (/** @type {string} */ _all, /** @type {string} */ octal) => `\\u00${Number.parseInt(octal, 8).toString(16).padStart(2, '0')}`))) : named;
  return plain.replace(/^b\//, '');
}

/**
 * Every line a commit added, of every commit that any branch, tag or other name of the repository
 * reaches, a merge against each of its parents. Files that git takes for binary are passed over.
 * @param {string} root
 * @returns {Promise<Found[]>}
 */
export async function scanHistory(root) {
  const git = spawn('git', ['log', '--all', '-m', '-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--format=%x01commit %H'], { cwd: root, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let complaint = '';
  git.stderr.on('data', (chunk) => (complaint += String(chunk)));
  const ended = new Promise((done) => git.on('close', done));
  /** @type {Found[]} */
  const found = [];
  let [commit, file, inHunk] = ['', /** @type {string | undefined} */ (undefined), false];
  for await (const line of createInterface({ input: git.stdout, crlfDelay: Infinity })) {
    if (line.startsWith('\u0001commit ')) [commit, file, inHunk] = [line.slice(8, 20), undefined, false];
    else if (line.startsWith('diff --git ')) [file, inHunk] = [undefined, false];
    else if (!inHunk && line.startsWith('+++ ')) file = pathOf(line);
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && file !== undefined && line.startsWith('+')) {
      for (const { rule, secret } of secretsIn(line.slice(1))) found.push({ rule, file, secret, where: `commit ${commit}` });
    }
  }
  const status = await ended;
  if (status !== 0) throw new Error(`git log ended with ${status}: ${complaint.trim().slice(0, 300)}`);
  return found;
}
