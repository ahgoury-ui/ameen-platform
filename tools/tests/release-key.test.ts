/** A release signs its packs with a key of its own. Production takes that key and refuses the development key, whoever says otherwise. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { DEVELOPMENT_KEYS } from '@ameen/packs';
import { makeSigningKeys } from '@ameen/server';
import { listFiles } from '../lib/files.mjs';
import { repoRoot } from './helpers.js';

const DEVELOPMENT = join(repoRoot, 'tools/pack-development-key.json');
const base = mkdtempSync(join(tmpdir(), 'ameen-release-'));
const at = (name: string): string => join(base, name);
const tool = (name: string, ...args: string[]) => spawnSync(process.execPath, [join(repoRoot, 'tools', name), ...args], { encoding: 'utf8' });
const signRelease = (root: string, ...args: string[]) => tool('sign-packs.mjs', '--release', '--root', root, ...args);

before(() => {
  for (const pack of ['bank', 'generic', 'hospitality']) cpSync(join(repoRoot, 'packs', pack), join(base, 'tree/packs', pack), { recursive: true });
  const { status, stdout, stderr } = tool('make-pack-key.mjs', '--public', at('public.json'), '--kid', 'test-release');
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /pkcs8/);
  writeFileSync(at('private.json'), stdout);
});
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

/** A production server of the packs of the tree, as far as its first line that says how the start went. */
async function start(trusted: string): Promise<{ readonly started: boolean; readonly log: string }> {
  mkdirSync(at('secrets'), { recursive: true });
  writeFileSync(at('secrets/signing-key.json'), JSON.stringify(makeSigningKeys('test').map((key) => cryptoRegistry.exportPrivateKey(key))));
  const price = { input: '1', output: '1' };
  writeFileSync(at('routes.json'), JSON.stringify({ currency: { code: 'USD', minorDigits: 2 }, providers: { own: { kind: 'openai-compatible', endpoint: 'https://models.example/v1', region: 'home-1', credentialRef: 'none' } }, routes: [{ id: 'one', provider: 'own', model: 'one', tier: 'small', price }], tasks: { classify: ['small'] }, defaults: { allowedRoutes: ['one'], budgets: { timeZone: 'UTC', daily: { cost: '1.00' } } } }));
  const env = { APP_ENV: 'production', STORE: 'sqlite', STORE_PATH: at(`store-${trusted}.db`), HOST: '127.0.0.1', PORT: '0', TRUSTED_PROXIES: 'none', SECRETS_DIR: at('secrets'), SIGNING_KEY_REF: 'file:signing-key.json', MODEL_PROVIDER: 'own', MODEL_ROUTES: at('routes.json'), MODEL_FIRST_START: 'empty', PACKS_DIR: at('tree/packs'), PACKS_TRUSTED_KEYS: at(trusted) };
  const { NODE_TEST_CONTEXT: _context, ...rest } = process.env;
  const child = spawn(process.execPath, [join(repoRoot, 'tools/serve.mjs')], { cwd: repoRoot, env: { ...rest, ...env }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let log = '';
  const started = await Promise.race([exited.then(() => false), new Promise<boolean>((resolve) => child.stderr?.on('data', (part: Buffer) => {
    log += part.toString();
    if (log.includes('"server.started"')) resolve(true);
  }))]);
  if (started) child.send('shutdown');
  await exited;
  return { started, log };
}

test('a key for packs has two algorithms; its public half holds nothing private; and none is written over another', () => {
  const [open, own] = [readFileSync(at('public.json'), 'utf8'), readFileSync(at('private.json'), 'utf8')];
  assert.deepEqual((JSON.parse(open) as { keys: { alg: string; kid: string }[] }).keys.map(({ alg, kid }) => [alg, kid]), [['ed25519', 'test-release-ed25519'], ['ml-dsa-65', 'test-release-ml-dsa-65']]);
  assert.doesNotMatch(open, /pkcs8/);
  assert.match(own, /pkcs8/);
  assert.equal(tool('make-pack-key.mjs', '--public', at('public.json')).status, 1);
  assert.equal(readFileSync(at('public.json'), 'utf8'), open);
});

test('a release is not signed without a key of its own, with half of one, or with the development key', () => {
  const before = readFileSync(at('tree/packs/bank/signature.json'), 'utf8');
  const half = JSON.parse(readFileSync(at('private.json'), 'utf8')) as { keys: unknown[] };
  writeFileSync(at('half.json'), JSON.stringify({ keys: half.keys.slice(0, 1) }));
  for (const [args, why] of [[[], /key of its own/], [['--key', DEVELOPMENT], /development key is public/], [['--key', at('half.json')], /one of them is missing/], [['--key', at('none.json')], /no such file/]] as const) {
    const { status, stderr } = signRelease(at('tree'), ...args);
    assert.equal(status, 1);
    assert.match(stderr, why);
  }
  assert.equal(readFileSync(at('tree/packs/bank/signature.json'), 'utf8'), before);
});

test('production does not start on packs of the development key: neither with the key of the release, nor when it is told to trust that one', async () => {
  writeFileSync(at('development.json'), JSON.stringify({ keys: DEVELOPMENT_KEYS }));
  const other = await start('public.json');
  assert.equal(other.started, false);
  assert.match(other.log, /signature_invalid/);
  const told = await start('development.json');
  assert.equal(told.started, false);
  assert.match(told.log, /development key is among the trusted keys/);
});

test('production starts on packs signed for the release, and a pack changed after that is refused', async () => {
  const signed = signRelease(at('tree'), '--key', at('private.json'));
  assert.equal(signed.status, 0, signed.stderr);
  assert.match(signed.stdout, /signed with test-release-ed25519 and test-release-ml-dsa-65/);
  const first = await start('public.json');
  assert.equal(first.started, true, first.log);
  writeFileSync(at('tree/packs/generic/README.md'), 'changed');
  const { started, log } = await start('public.json');
  assert.equal(started, false);
  assert.match(log, /signature_invalid/);
});

test('beside the fixtures of tests, the only private key in this repository is the one that nobody trusts', () => {
  const holds = listFiles(repoRoot).filter((path) => !path.includes('/tests/') && /\.(json|pem|key|mjs|js|ts|ya?ml|sh|env|conf|service|example)$|file$/i.test(path) && existsSync(join(repoRoot, path)) && /"pkcs8"\s*:\s*"[\w-]{40}|BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s+\w{40}/.test(readFileSync(join(repoRoot, path), 'utf8')));
  assert.deepEqual(holds, ['tools/pack-development-key.json']);
  assert.ok(readdirSync(join(repoRoot, 'deploy')).length > 0);
});
