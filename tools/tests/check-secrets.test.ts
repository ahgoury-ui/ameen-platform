/**
 * The secret scan finds one planted secret of every kind it knows, in the files and in the history
 * after the line is gone; it allows only what an exact entry names; and with half a history it never passes.
 * The planted secrets are put together here from parts, so that this file holds none of them.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { RULES, secretsIn } from '../lib/secret-rules.mjs';
import { makeTree, runTool, type ToolResult } from './helpers.js';

const RANDOM = 'q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5aEu0oKiMxSzQwHyVbCnAr';
const B64 = `${RANDOM}${RANDOM}`;
/** One secret of each kind, by the id of its rule. */
const PLANTED: Readonly<Record<string, string>> = {
  private_key_pem: ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' '),
  private_key_der: `${'MC4CAQ'}${'AwBQYDK2VwBCIEI'}${B64.slice(0, 43)}`,
  private_key_jwk: `{ "kty": "OKP", "${'d'}": "${B64.slice(0, 43)}" }`,
  cloud_access_key: `${'AK'}${'IA'}Q7RK2ZTX9MB4VN8S`,
  code_host_token: `${'gh'}${'p_'}${RANDOM.slice(0, 36)}`,
  model_provider_key: `${'sk'}-${'ant'}-${RANDOM}`,
  google_api_key: `${'AI'}${'za'}${RANDOM.slice(0, 35)}`,
  chat_token: `${'xo'}${'xb'}-${'1234567890'}-${RANDOM.slice(0, 24)}`,
  payment_key: `${'sk'}_${'live'}_${RANDOM.slice(0, 24)}`,
  storage_account_key: `DefaultEndpointsProtocol=https;AccountName=demo;${'Account'}${'Key'}=${B64.slice(0, 86)}==`,
  signed_token: `${'ey'}${'J'}hbGciOiJSUzI1NiJ9${RANDOM.slice(0, 8)}.${'ey'}${'J'}pc3MiOiJodHRwczovL2lk${RANDOM.slice(0, 8)}.${RANDOM}`,
  address_with_password: `postgres://app:${RANDOM.slice(0, 16)}${'@'}db.internal:5432/app`,
  assigned_secret: `const api${'Key'} = '${RANDOM.slice(0, 32)}';`,
};
/** The text of each that is the secret itself, as the report must never show it. */
const secretOf = (kind: string): string => secretsIn(PLANTED[kind] as string)[0]?.secret ?? '';
const digestOf = (text: string): string => cryptoRegistry.hash('sha-256', text).value;

const git = (root: string, ...args: string[]): string => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env;
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', ...args], { cwd: root, env, encoding: 'utf8' });
};
const put = (root: string, path: string, text: string | undefined): void => {
  if (text === undefined) return rmSync(join(root, path));
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
/** A repository with one commit for each step: the files that are written, or removed where the text is undefined. */
function repository(t: TestContext, ...steps: readonly Readonly<Record<string, string | undefined>>[]): string {
  const root = makeTree(t, { 'README.md': 'A tree.\n' });
  git(root, 'init', '--quiet');
  for (const [n, files] of [{}, ...steps].entries()) {
    for (const [path, text] of Object.entries(files)) put(root, path, text);
    git(root, 'add', '--all');
    git(root, 'commit', '--quiet', '--allow-empty', '-m', `step ${n}`);
  }
  return root;
}
const scan = (root: string, env: NodeJS.ProcessEnv = {}): Promise<ToolResult> => runTool('check-secrets.mjs', root, env);

test('the rules of the scan and the secrets planted here are the same kinds, and each is found by its own rule', () => {
  assert.deepEqual(Object.keys(PLANTED).sort(), RULES.map(({ id }) => id).sort());
  for (const [kind, text] of Object.entries(PLANTED)) assert.deepEqual(secretsIn(text).map(({ rule }) => rule), [kind], kind);
});

test('a planted secret of every kind is found in a file, and in the history after its line and its file are gone; what is found is never printed', async (t) => {
  const kinds = Object.keys(PLANTED);
  const planted = Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, `first\n${PLANTED[kind]}\nlast\n`]));
  const inFiles = await scan(repository(t, planted));
  assert.equal(inFiles.code, 1, inFiles.output);
  const gone = repository(t, planted, Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, 'first\nlast\n'])), Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, undefined])));
  const inHistory = await scan(gone);
  assert.equal(inHistory.code, 1, inHistory.output);
  for (const kind of kinds) {
    assert.match(inFiles.output, new RegExp(`in deploy/${kind}\\.txt \\(line 2, commit [0-9a-f]{12}\\); rule ${kind}, digest ${digestOf(secretOf(kind))}`), kind);
    assert.match(inHistory.output, new RegExp(`in deploy/${kind}\\.txt \\(commit [0-9a-f]{12}\\); rule ${kind}, digest`), kind);
    for (const { output } of [inFiles, inHistory]) assert.equal(output.includes(secretOf(kind)), false, `${kind}: the secret itself is printed`);
  }
  assert.match(inHistory.output, /secrets: 13 found\. .*removing the line does not take it out of the history/);
});

test('a secret that only a branch nobody merged holds, or only the making of a merge, is found', async (t) => {
  const root = repository(t, { 'a.txt': 'a\n' });
  git(root, 'checkout', '--quiet', '-b', 'side');
  put(root, 'side.txt', `${PLANTED['cloud_access_key']}\n`);
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '-m', 'side');
  git(root, 'checkout', '--quiet', 'main');
  const onBranch = await scan(root);
  assert.equal(onBranch.code, 1, onBranch.output);
  assert.match(onBranch.output, /in side\.txt \(commit [0-9a-f]{12}\); rule cloud_access_key/);

  const merged = repository(t, { 'a.txt': 'a\n' });
  git(merged, 'checkout', '--quiet', '-b', 'side');
  put(merged, 'b.txt', 'b\n');
  git(merged, 'add', '--all');
  git(merged, 'commit', '--quiet', '-m', 'side');
  git(merged, 'checkout', '--quiet', 'main');
  put(merged, 'c.txt', 'c\n');
  git(merged, 'add', '--all');
  git(merged, 'commit', '--quiet', '-m', 'main goes on');
  git(merged, 'merge', '--quiet', '--no-ff', '--no-commit', 'side');
  put(merged, 'a.txt', `a\n${PLANTED['payment_key']}\n`);
  git(merged, 'add', '--all');
  git(merged, 'commit', '--quiet', '-m', 'merge');
  put(merged, 'a.txt', 'a\n');
  git(merged, 'add', '--all');
  git(merged, 'commit', '--quiet', '-m', 'taken out');
  const inMerge = await scan(merged);
  assert.equal(inMerge.code, 1, inMerge.output);
  assert.match(inMerge.output, /in a\.txt \(commit [0-9a-f]{12}\); rule payment_key/);
});

test('what is allowed is one text in one file for a stated reason: no folder, no pattern, and no entry that allows nothing any more', async (t) => {
  const key = PLANTED['private_key_der'] as string;
  const entry = { rule: 'private_key_der', file: 'tests/key.ts', digest: digestOf(secretOf('private_key_der')), reason: 'A key made for one test and used for nothing else.' };
  const tree = (allowed: unknown, more: Record<string, string> = {}): Record<string, string> => ({ 'tests/key.ts': `export const KEY = '${key}';\n`, 'security/secrets-allowed.json': JSON.stringify(allowed), ...more });
  const passed = await scan(repository(t, tree([entry])));
  assert.equal(passed.code, 0, passed.output);
  assert.match(passed.output, /secrets: nothing in the files and nothing in the history that security\/secrets-allowed\.json does not allow \(1 of its 1 entries are in use, 13 kinds are looked for\)/);

  // The same key in another file, and another key in the same file, are not what was allowed.
  const elsewhere = await scan(repository(t, tree([entry], { 'src/key.ts': `export const KEY = '${key}';\n` })));
  assert.match(elsewhere.output, /in src\/key\.ts \(line 1, commit [0-9a-f]{12}\); rule private_key_der/);
  const another = await scan(repository(t, tree([entry], { 'tests/key.ts': `export const KEY = '${key}';\nexport const OTHER = '${key.slice(0, -4)}abcd';\n` })));
  assert.match(another.output, /in tests\/key\.ts \(line 2, commit [0-9a-f]{12}\); rule private_key_der/);
  assert.deepEqual([elsewhere.code, another.code], [1, 1]);

  const idle = await scan(repository(t, tree([entry, { ...entry, file: 'tests/gone.ts' }])));
  assert.equal(idle.code, 1, idle.output);
  assert.match(idle.output, /security\/secrets-allowed\.json allows what is nowhere any more: private_key_der tests\/gone\.ts /);
  // An entry for what only the history holds is in use.
  const before = await scan(repository(t, tree([entry]), { 'tests/key.ts': 'export const KEY = undefined;\n' }));
  assert.equal(before.code, 0, before.output);

  // An entry is read as it is in the files now, so one repository is enough for these.
  const one = repository(t, tree([entry]));
  for (const wrong of [{ ...entry, file: 'tests/' }, { ...entry, file: 'tests/*.ts' }, { ...entry, reason: 'test' }, { ...entry, rule: 'anything' }, { ...entry, digest: 'x' }, { rule: entry.rule, file: entry.file, reason: entry.reason }]) {
    put(one, 'security/secrets-allowed.json', JSON.stringify([wrong]));
    const refused = await scan(one);
    assert.notEqual(refused.code, 0, JSON.stringify(wrong));
    assert.match(refused.output, /every entry names a rule, one file, the digest of the text and a reason of a sentence/);
  }
});

test('with only the last commits, or no history at all, the scan says SKIP and never passes; where the history is required it fails', async (t) => {
  const whole = repository(t, { 'old.txt': `${PLANTED['code_host_token']}\n` }, { 'old.txt': undefined }, { 'new.txt': 'new\n' });
  assert.equal((await scan(whole)).code, 1);
  const shallow = makeTree(t, {});
  git(shallow, 'clone', '--quiet', '--depth', '1', pathToFileURL(whole).href, 'copy');
  const copy = join(shallow, 'copy');
  const skipped = await scan(copy);
  assert.equal(skipped.code, 3, skipped.output);
  assert.match(skipped.output, /^SKIP {2}secrets: nothing in the files as they are, but only the last commits are here \(a shallow clone\), so the history was searched in part/m);
  assert.doesNotMatch(skipped.output, /nothing in the history/);
  const required = await scan(copy, { REQUIRE_HISTORY: '1' });
  assert.equal(required.code, 1, required.output);
  assert.match(required.output, /^FAIL {2}secrets: /m);
  // Once all of it is fetched, what it holds is found.
  git(copy, 'fetch', '--quiet', '--unshallow');
  assert.equal((await scan(copy)).code, 1);

  const plain = makeTree(t, { 'a.txt': 'a\n' });
  const none = await scan(plain);
  assert.equal(none.code, 3, none.output);
  assert.match(none.output, /^SKIP {2}secrets: nothing in the files as they are, but there is no history here to search/m);
  assert.equal((await scan(plain, { REQUIRE_HISTORY: '1' })).code, 1);
  // A secret in the files is a failure whatever is known of the history.
  const found = await scan(makeTree(t, { 'a.txt': `${PLANTED['chat_token']}\n` }));
  assert.equal(found.code, 1, found.output);
});

test('what only looks like a secret is left alone: a variable, a placeholder, a word, a public key, a pattern that finds secrets', () => {
  const harmless = [
    'DATABASE_URL=postgres://app:${DB_PASSWORD}@db.internal:5432/app',
    'postgres://user:<password>@host/db and https://user:password@host.example/',
    'const password = "correct-horse-battery-staple-again";',
    "token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'",
    `"x": "${B64.slice(0, 43)}", "kid": "es-1"`,
    'MCowBQYDK2VwAyEAq7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5aEu0oKiMxSzQ',
    '/\\bsk-[A-Za-z0-9_-]{16,}\\b/u, /-----BEGIN [A-Z ]*PRIVATE KEY-----/u',
    'sk-ant-api03-your-key-here and sk-test and AKIA1234',
    '-----BEGIN PUBLIC KEY----- and -----BEGIN CERTIFICATE-----',
    'https://example.com/a:b@c and mailto:someone@example.com at 10:30:45@noon',
  ];
  for (const line of harmless) assert.deepEqual(secretsIn(line), [], line);
});
