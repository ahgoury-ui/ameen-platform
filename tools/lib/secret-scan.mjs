/**
 * The places the secret scan reads: the files of the tree as they are, what is staged, every line that
 * any commit of the history added, and what commits and tags say of themselves. Git is asked for the
 * history; nothing is fetched and nothing is changed.
 *
 * What is read is read as bytes and parted at line feeds only: a carriage return or a separator of
 * Unicode inside a line parts nothing, so no line can pass for a heading of git's output. A file is
 * text for this scan whatever git or `.gitattributes` call it. Text in UTF-16, and any file that holds
 * zero bytes, is read as its bytes without the zeros, which leaves the Latin letters of UTF-16 as they
 * are. Not read, and said by the check: what is packed or encoded inside a file (an archive, a picture,
 * base64 of a secret), and objects that no branch, tag or other name of the repository reaches.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listRepositoryFiles } from './files.mjs';
import { secretsIn } from './secret-rules.mjs';

/** @typedef {{ rule: string, file: string, secret: string, where: string }} Found */

/** Git without what a hook or a caller set for another repository. */
function gitEnv() {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  return env;
}
/** Names of files as they are, and not in the quoted form git has for letters beyond ASCII. */
const GIT = ['-c', 'core.quotepath=off'];
const PATCH = ['--text', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];

/**
 * Bytes as the text they are searched as: UTF-8, or, where there are zero bytes or the mark of UTF-16, each byte a character and the zeros left out.
 * @param {Buffer} bytes
 */
export function textOf(bytes) {
  const wide = bytes.includes(0) || (bytes.length > 1 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)));
  return wide ? bytes.toString('latin1').replaceAll('\u0000', '') : bytes.toString('utf8');
}

/**
 * @param {string} text
 * @param {string} file
 * @param {(line: number) => string} where
 * @returns {Found[]}
 */
function secretsOf(text, file, where) {
  /** @type {Found[]} */
  const found = [];
  text.split('\n').forEach((line, index) => {
    for (const { rule, secret } of secretsIn(line.endsWith('\r') ? line.slice(0, -1) : line)) found.push({ rule, file, secret, where: where(index + 1) });
  });
  return found;
}

/**
 * @param {string} root
 * @returns {Found[]} what the files hold now, every one of them: those git knows and those it would add
 */
export function scanTree(root) {
  return listRepositoryFiles(root).flatMap((file) => {
    try {
      return secretsOf(textOf(readFileSync(join(root, file))), file, (line) => `line ${line}`);
    } catch {
      // Gone between the listing and the reading.
      return [];
    }
  });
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
 * The path a line `+++ b/…` names, as the tree names it. Git still writes one with a quote, a backslash or a control character in quotes.
 * @param {Buffer} line
 * @returns {string | undefined}
 */
function pathOf(line) {
  const named = line.subarray(4);
  if (named.toString('latin1') === '/dev/null') return undefined;
  // After a name with a space in it git writes a tab, which is no part of the name.
  if (named[0] !== 0x22) return named.toString('utf8').replace(/\t$/, '').replace(/^b\//, '');
  const bytes = /** @type {string} */ (JSON.parse(named.toString('latin1').replace(/\\(\d{3})/g, (/** @type {string} */ _all, /** @type {string} */ octal) => `\\u00${Number.parseInt(octal, 8).toString(16).padStart(2, '0')}`)));
  return Buffer.from(bytes, 'latin1').toString('utf8').replace(/^b\//, '');
}

/**
 * The output of a git command, line by line, parted at line feeds and at nothing else.
 * @param {string} root
 * @param {readonly string[]} args
 * @returns {AsyncGenerator<Buffer>}
 */
async function* linesOf(root, args) {
  const git = spawn('git', [...GIT, ...args], { cwd: root, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let complaint = '';
  git.stderr.on('data', (chunk) => (complaint += String(chunk)));
  const ended = new Promise((done) => git.on('close', done));
  let rest = Buffer.alloc(0);
  for await (const chunk of git.stdout) {
    let from = 0;
    for (let at = chunk.indexOf(0x0a); at !== -1; at = chunk.indexOf(0x0a, from)) {
      yield rest.length === 0 ? chunk.subarray(from, at) : Buffer.concat([rest, chunk.subarray(from, at)]);
      rest = Buffer.alloc(0);
      from = at + 1;
    }
    rest = Buffer.concat([rest, chunk.subarray(from)]);
  }
  if (rest.length > 0) yield rest;
  const status = await ended;
  if (status !== 0) throw new Error(`git ${args[0]} ended with ${status}: ${complaint.trim().slice(0, 300)}`);
}

/**
 * The lines that patches add. Inside a hunk every line begins with the sign git gives it, so nothing a file
 * holds is read as a heading: a heading is a line that begins otherwise.
 * @param {string} root
 * @param {readonly string[]} args
 * @param {string} staged where a line is said to be when no commit is named
 * @returns {Promise<Found[]>}
 */
async function added(root, args, staged) {
  /** @type {Found[]} */
  const found = [];
  let [where, file, inHunk] = [staged, /** @type {string | undefined} */ (undefined), false];
  for await (const line of linesOf(root, args)) {
    const first = line[0];
    if (first === 0x01 && line.subarray(1, 8).toString('latin1') === 'commit ') [where, file, inHunk] = [`commit ${line.subarray(8, 20).toString('latin1')}`, undefined, false];
    else if (first === 0x64 && line.subarray(0, 11).toString('latin1') === 'diff --git ') [file, inHunk] = [undefined, false];
    else if (!inHunk && first === 0x2b && line.subarray(0, 4).toString('latin1') === '+++ ') file = pathOf(line);
    else if (first === 0x40 && line[1] === 0x40) inHunk = true;
    else if (inHunk && file !== undefined && first === 0x2b) found.push(...secretsOf(textOf(line.subarray(1)), file, () => where));
  }
  return found;
}

/**
 * What commits and tags say of themselves: a secret pasted into a message is in the history like one in a file.
 * @param {string} root
 * @returns {Found[]}
 */
function messages(root) {
  const ask = (/** @type {string[]} */ args) => {
    const { status, stdout, stderr } = spawnSync('git', [...GIT, ...args], { cwd: root, env: gitEnv(), maxBuffer: 512 * 1024 * 1024 });
    if (status !== 0) throw new Error(`git ${args[0]} ended with ${status}: ${String(stderr).trim().slice(0, 300)}`);
    return textOf(stdout).split('\u0000').filter((record) => record.trim() !== '');
  };
  const commits = ask(['log', '--all', '-z', '--format=%H%n%B']).flatMap((record) => secretsOf(record.slice(record.indexOf('\n') + 1), '(the message of a commit)', () => `commit ${record.trimStart().slice(0, 12)}`));
  const tags = ask(['for-each-ref', '--format=%(refname:short)%0a%(contents)%00', 'refs/tags']).flatMap((record) => secretsOf(record.slice(record.indexOf('\n') + 1), '(the message of a tag)', () => `tag ${record.trimStart().split('\n')[0]}`));
  return [...commits, ...tags];
}

/**
 * Every line a commit added, of every commit that any branch, tag or other name of the repository
 * reaches, a merge against each of its parents; what is staged and not committed yet; and the
 * messages of commits and tags.
 * @param {string} root
 * @returns {Promise<Found[]>}
 */
export async function scanHistory(root) {
  const committed = await added(root, ['log', '--all', '-m', '-p', ...PATCH, '--format=%x01commit %H'], '');
  const staged = await added(root, ['diff', '--cached', ...PATCH], 'staged, not committed');
  return [...committed, ...staged, ...messages(root)];
}
