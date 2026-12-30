/**
 * Looks for keys and passwords in the files of the repository, in what is staged, in every line its
 * history ever added and in the messages of its commits and tags (tools/lib/secret-rules.mjs says which
 * forms, tools/lib/secret-scan.mjs how the places are read). Nothing is installed and no network is used.
 * A key that is made for a test is allowed by an exact entry in security/secrets-allowed.json: the
 * rule, the file, the digest of the text, and the reason. No folder and no file is allowed as a whole,
 * and an entry that allows nothing any more is itself a failure. What is found is never printed, only
 * where it is. Its digest is printed with --digests alone: the digest of a short password can be guessed
 * from, and the output of a workflow is read by everybody. The digests in the list of what is allowed
 * are of test material that stands in the repository in the clear.
 * Not searched, and said at the end of every run: what is packed or encoded inside a file, and objects
 * that no branch, tag or other name of the repository reaches.
 * Where only the last commits are here (a shallow clone), or no history at all, the stage says SKIP and
 * not PASS; REQUIRE_HISTORY=1 makes that a failure. Needs the kernel built (`npm run check:secrets` does).
 * Usage: node tools/check-secrets.mjs [--root <dir>] [--digests]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cryptoRegistry } from '@ameen/kernel';
import { rootFromArgs } from './lib/files.mjs';
import { SKIPPED } from './lib/find-browser.mjs';
import { RULES } from './lib/secret-rules.mjs';
import { historyOf, scanHistory, scanTree } from './lib/secret-scan.mjs';

const ALLOWED = 'security/secrets-allowed.json';
const root = rootFromArgs([], ['digests']);
const withDigests = process.argv.includes('--digests');
const NOT_SEARCHED = 'Not searched: what is packed or encoded inside a file, and objects that no name of the repository reaches';
const digestOf = (/** @type {string} */ text) => cryptoRegistry.hash('sha-256', text).value;
const nameOf = (/** @type {{ rule: string, file: string, digest: string }} */ { rule, file, digest }) => `${rule} ${file} ${digest}`;

/** @returns {{ rule: string, file: string, digest: string, reason: string }[]} */
function readAllowed() {
  if (!existsSync(join(root, ALLOWED))) return [];
  const entries = JSON.parse(readFileSync(join(root, ALLOWED), 'utf8'));
  const rules = new Set(RULES.map(({ id }) => id));
  const whole = Array.isArray(entries) && entries.every((one) => rules.has(one?.rule) && typeof one.file === 'string' && !/[*?]|\/$/.test(one.file) && /^[A-Za-z0-9_-]{43}$/.test(one.digest ?? '') && typeof one.reason === 'string' && one.reason.trim().length >= 20);
  if (!whole) throw new Error(`${ALLOWED}: every entry names a rule, one file, the digest of the text and a reason of a sentence`);
  return entries;
}

const history = historyOf(root);
const found = [...scanTree(root), ...(history === 'none' ? [] : await scanHistory(root))];
const allowed = readAllowed();
const used = new Set();
/** One line for each thing that was found, however often and wherever: file and digest say what it is. @type {Map<string, { rule: string, file: string, digest: string, where: string[] }>} */
const refused = new Map();
for (const { rule, file, secret, where } of found) {
  const one = { rule, file, digest: digestOf(secret) };
  if (allowed.some((entry) => nameOf(entry) === nameOf(one))) used.add(nameOf(one));
  else refused.set(nameOf(one), { ...one, where: [...(refused.get(nameOf(one))?.where ?? []), where] });
}

let failed = false;
for (const { rule, file, digest, where } of refused.values()) {
  failed = true;
  const places = [...new Set(where)];
  console.error(`secrets: ${RULES.find(({ id }) => id === rule)?.finds} in ${file} (${places.slice(0, 3).join(', ')}${places.length > 3 ? `, and ${places.length - 3} more` : ''}); rule ${rule}${withDigests ? `, digest ${digest}` : ''}`);
}
if (failed) console.error(`secrets: ${refused.size} found. A real one: take it out of use where it was issued, at once; removing the line does not take it out of the history. One that was made for a test: run this again with --digests, on your own computer, and add its rule, file, digest and the reason to ${ALLOWED}.`);
// With half a history nobody can say that an entry allows nothing any more.
const idle = history === 'whole' ? allowed.filter((entry) => !used.has(nameOf(entry))) : [];
for (const entry of idle) console.error(`secrets: ${ALLOWED} allows what is nowhere any more: ${nameOf(entry)}`);

if (failed || idle.length > 0) process.exitCode = 1;
else if (history !== 'whole') {
  const required = process.env['REQUIRE_HISTORY'] === '1';
  console.error(`${required ? 'FAIL' : 'SKIP'}  secrets: nothing in the files as they are, but ${history === 'shallow' ? 'only the last commits are here (a shallow clone), so the history was searched in part' : 'there is no history here to search'}; fetch all of it (git fetch --unshallow)`);
  process.exitCode = required ? 1 : SKIPPED;
} else console.log(`secrets: nothing in the files and nothing in the history that ${ALLOWED} does not allow (${used.size} of its ${allowed.length} entries are in use, ${RULES.length} kinds are looked for). ${NOT_SEARCHED}`);
