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
  registry_token: `${'np'}${'m_'}${RANDOM.slice(0, 36)}`,
  google_oauth: `${'GOC'}${'SPX'}-${RANDOM.slice(0, 28)}`,
  chat_webhook: `https://hooks.${'slack'}.com/${'services'}/T0${RANDOM.slice(0, 8)}/B0${RANDOM.slice(8, 16)}/${RANDOM.slice(0, 24)}`,
  bearer_header: `${'Author'}ization: ${'Bear'}er ${RANDOM.slice(0, 40)}`,
  assigned_plain: `API_${'KEY'}=${RANDOM.slice(0, 40)}`,
  assigned_in_command: `docker run -e SIGNING_${'KEY'}=${RANDOM.slice(4, 44)} registry.example/app:1`,
  assigned_password: `pass${'word'} = "Tr0ub4dor&3-${RANDOM.slice(0, 6)}!"`,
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
const put = (root: string, path: string, text: string | Buffer | undefined): void => {
  if (text === undefined) return rmSync(join(root, path));
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
/** A repository with one commit for each step: the files that are written, or removed where the text is undefined. */
function repository(t: TestContext, ...steps: readonly Readonly<Record<string, string | Buffer | undefined>>[]): string {
  const root = makeTree(t, { 'README.md': 'A tree.\n' });
  git(root, 'init', '--quiet');
  for (const [n, files] of [{}, ...steps].entries()) {
    for (const [path, text] of Object.entries(files)) put(root, path, text);
    git(root, 'add', '--all');
    git(root, 'commit', '--quiet', '--allow-empty', '-m', `step ${n}`);
  }
  return root;
}
const scan = (root: string, env: NodeJS.ProcessEnv = {}, args: readonly string[] = []): Promise<ToolResult> => runTool('check-secrets.mjs', root, env, args);

test('the rules of the scan and the secrets planted here are the same kinds, and each is found by its own rule', () => {
  assert.deepEqual(Object.keys(PLANTED).sort(), RULES.map(({ id }) => id).sort());
  for (const [kind, text] of Object.entries(PLANTED)) assert.deepEqual(secretsIn(text).map(({ rule }) => rule), [kind], kind);
});

test('a planted secret of every kind is found in a file, and in the history after its line and its file are gone; what is found is never printed', async (t) => {
  const kinds = Object.keys(PLANTED);
  const planted = Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, `first\n${PLANTED[kind]}\nlast\n`]));
  const inFiles = await scan(repository(t, planted), {}, ['--digests']);
  assert.equal(inFiles.code, 1, inFiles.output);
  const gone = repository(t, planted, Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, 'first\nlast\n'])), Object.fromEntries(kinds.map((kind) => [`deploy/${kind}.txt`, undefined])));
  const inHistory = await scan(gone);
  assert.equal(inHistory.code, 1, inHistory.output);
  for (const kind of kinds) {
    assert.match(inFiles.output, new RegExp(`in deploy/${kind}\\.txt \\(line 2, commit [0-9a-f]{12}\\); rule ${kind}, digest ${digestOf(secretOf(kind))}`), kind);
    assert.match(inHistory.output, new RegExp(`in deploy/${kind}\\.txt \\(commit [0-9a-f]{12}\\); rule ${kind}$`, 'm'), kind);
    for (const { output } of [inFiles, inHistory]) assert.equal(output.includes(secretOf(kind)), false, `${kind}: the secret itself is printed`);
  }
  assert.match(inHistory.output, /secrets: 20 found\. .*removing the line does not take it out of the history/);
  // A digest of a short password can be guessed from: it is printed to nobody who did not ask.
  assert.doesNotMatch(inHistory.output, /digest [A-Za-z0-9_-]{43}/);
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
  assert.match(passed.output, /secrets: nothing in the files and nothing in the history that security\/secrets-allowed\.json does not allow \(1 of its 1 entries are in use, 20 kinds are looked for\)\. Not searched: what is packed or encoded inside a file, and objects that no name of the repository reaches/);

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
    'API_KEY=${{ secrets.API_KEY }}', 'API_KEY=changeme', 'password: <your password here>', 'tokenEndpoint: https://sign-in.example/token', 'clientSecretRef: env:EXCHANGE_SECRET',
    'const secretKey = createTheSigningKeyOfTheTenant(scope, purpose, 1);', 'token = responseOfTheIssuer.accessToken;', 'password: "${DB_PASSWORD}"', 'password = "correct horse battery staple"',
    'Authorization: Bearer <token>', 'authorization: `Bearer ${token.reveal()}`', 'Authorization: Bearer $TOKEN', 'redis://:${REDIS_PASSWORD}@cache:6379', 'key: packages/kernel/tests/vectors/a-long-path-to-file-number-12',
    '-----BEGIN PGP PUBLIC KEY BLOCK-----', 'npm_config_cache and hf_hub_download and ya29.example',
  ];
  for (const line of harmless) assert.deepEqual(secretsIn(line), [], line);
});

/** The same letters as UTF-16, with its mark in front. */
const utf16 = (text: string, big = false): Buffer => {
  const bytes = Buffer.from(`\ufeff${text}`, 'utf16le');
  return big ? bytes.swap16() : bytes;
};

test('nothing a file holds hides the rest of it: a carriage return or a separator of Unicode before words of git, UTF-16, a zero byte, and what git or its attributes call binary', async (t) => {
  const [first, second, third, fourth, fifth, sixth] = ['cloud_access_key', 'payment_key', 'code_host_token', 'chat_token', 'google_api_key', 'registry_token'].map((kind) => PLANTED[kind] as string);
  const files = {
    // Read line by line at every kind of line end, the second line would pass for the heading of another file, and the secret after it for nothing.
    'notes/a.txt': `x\rdiff --git a/x b/x\r${first}\n`,
    'notes/b.txt': `x\u2028diff --git a/x b/x\u2028@@ -1 +1 @@\u2028${second}\n`,
    'notes/wide-le.txt': utf16(`first\r\n${third}\r\nlast\r\n`),
    'notes/wide-be.txt': utf16(`first\n${fourth}\n`, true),
    'notes/blob.bin': Buffer.concat([Buffer.from([0, 1, 2, 0, 255, 254]), Buffer.from(`\n${fifth}\n`), Buffer.from([0, 0, 7])]),
    'notes/marked.dat': `a\n${sixth}\n`,
    'notes/unmarked.cfg': `${PLANTED['assigned_plain']}\n`,
    '.gitattributes': 'notes/marked.dat binary\nnotes/unmarked.cfg -diff\n',
  };
  const names = Object.keys(files).filter((name) => name.startsWith('notes/'));
  const inFiles = await scan(repository(t, files));
  const inHistory = await scan(repository(t, files, Object.fromEntries(names.map((name) => [name, undefined]))));
  assert.deepEqual([inFiles.code, inHistory.code], [1, 1], inHistory.output);
  for (const name of names) {
    assert.match(inFiles.output, new RegExp(`in ${name.replace('.', '\\.')} \\(line \\d+, commit`), `${name} in the files: ${inFiles.output}`);
    assert.match(inHistory.output, new RegExp(`in ${name.replace('.', '\\.')} \\(commit`), `${name} in the history: ${inHistory.output}`);
  }
  assert.match(inHistory.output, /secrets: 7 found/);
});

test('a secret in a file of settings needs no quotes to be found: .env, YAML and ini, with a comment behind it or a carriage return', () => {
  const value = RANDOM.slice(0, 40);
  for (const line of [`API_KEY=${value}`, `export DB_PASSWORD=${value}`, `password: ${value.slice(0, 32)}`, `  client_secret: ${value}   # from the console`, `aws_secret_access_key = ${value}`, `access-token=${value} ; old`, `"apiKey": ${value}`]) {
    assert.deepEqual(secretsIn(line).map(({ rule, secret }) => [rule, secret]), [['assigned_plain', line.includes('password:') ? value.slice(0, 32) : value]], line);
  }
  const address = `redis://:${RANDOM.slice(0, 16)}${'@'}cache.internal:6379`;
  assert.deepEqual(secretsIn(address).map(({ rule }) => rule), ['address_with_password']);
  assert.deepEqual(secretsIn(['-----BEGIN', 'PGP', 'PRIVATE', 'KEY', 'BLOCK-----'].join(' ')).map(({ rule }) => rule), ['private_key_pem']);
  for (const token of [`${'h'}f_${RANDOM.slice(0, 34)}`, `${'ya'}29.${RANDOM.slice(0, 40)}`, `https://${'discord'}.com/api/${'webhooks'}/123456789012345678/${RANDOM}`]) assert.equal(secretsIn(`x = ${token}`).length, 1, token.slice(0, 8));
});

test('what is said of a commit or a tag, and what is staged and not committed, is searched like a file; a file is named the same in the tree and in the history, whatever letters its name has', async (t) => {
  const root = repository(t, { 'a.txt': 'a\n' });
  git(root, 'commit', '--quiet', '--allow-empty', '-m', `rotate the key\n\nthe old one was ${PLANTED['code_host_token']}`);
  const said = await scan(root);
  assert.match(said.output, /in \(the message of a commit\) \(commit [0-9a-f]{12}\); rule code_host_token/);
  const tagged = repository(t, { 'a.txt': 'a\n' });
  git(tagged, 'tag', '-a', 'v1', '-m', `released with ${PLANTED['payment_key']}`);
  assert.match((await scan(tagged)).output, /in \(the message of a tag\) \(tag v1\); rule payment_key/);

  // Staged, and then taken out of the file again: only the index holds it.
  const staged = repository(t, { 'a.txt': 'a\n' });
  put(staged, 'b.txt', `${PLANTED['chat_token']}\n`);
  git(staged, 'add', 'b.txt');
  put(staged, 'b.txt', 'nothing\n');
  const held = await scan(staged);
  assert.equal(held.code, 1, held.output);
  assert.match(held.output, /in b\.txt \(staged, not committed\); rule chat_token/);

  const name = 'ملاحظات العميل/été 2026 final.txt';
  const named = repository(t, { [name]: `${PLANTED['cloud_access_key']}\n` });
  const both = await scan(named);
  assert.ok(both.output.includes(`in ${name} (line 1, commit `), both.output);
  assert.match(both.output, /secrets: 1 found/);
  const entry = { rule: 'cloud_access_key', file: name, digest: digestOf(secretOf('cloud_access_key')), reason: 'A key made for one test and used for nothing else.' };
  put(named, 'security/secrets-allowed.json', JSON.stringify([entry]));
  git(named, 'add', '--all');
  git(named, 'commit', '--quiet', '-m', 'allowed');
  assert.equal((await scan(named)).code, 0, 'one entry allows it in both places');
});
