/** A release signs its packs with a key of its own. Production takes that key and refuses the development key, whoever says otherwise. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { configFromEnv, cryptoRegistry, platformScope } from '@ameen/kernel';
import { DEVELOPMENT_KEYS } from '@ameen/packs';
import { makeSigningKeys, startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { listFiles } from '../lib/files.mjs';
import { repoRoot } from './helpers.js';

const DEVELOPMENT = join(repoRoot, 'tools/pack-development-key.json');
const base = mkdtempSync(join(tmpdir(), 'ameen-release-'));
const at = (name: string): string => join(base, name);
const tool = (name: string, ...args: string[]) => spawnSync(process.execPath, [join(repoRoot, 'tools', name), ...args], { encoding: 'utf8' });
/** As the guide says it, through npm, which prints lines of its own. */
const makeKey = (own: string, open: string, ...args: string[]) => spawnSync(`npm run make:pack-key -- --private "${own}" --public "${open}" ${args.join(' ')}`, { cwd: repoRoot, encoding: 'utf8', shell: true });
const idOf = (name: string): string => (JSON.parse(readFileSync(at(name), 'utf8')) as { id: string }).id;
const signRelease = (root: string, ...args: string[]) => tool('sign-packs.mjs', '--release', '--root', root, ...args);

before(() => {
  for (const pack of ['bank', 'generic', 'hospitality']) cpSync(join(repoRoot, 'packs', pack), join(base, 'tree/packs', pack), { recursive: true });
  const { status, stdout, stderr } = makeKey(at('private.json'), at('public.json'), '--kid', 'test-release');
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stdout + stderr, /pkcs8|"keys"/, 'the private half is printed nowhere');
});
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

type Environment = Readonly<Record<string, string | undefined>>;
/** What a production server of the packs of the tree is told. */
function production(trusted: string, over: Environment = {}): Environment {
  mkdirSync(at('secrets'), { recursive: true });
  writeFileSync(at('secrets/signing-key.json'), JSON.stringify(makeSigningKeys('test').map((key) => cryptoRegistry.exportPrivateKey(key))));
  // One for all of them: the keys of the tenants of one start are opened by the next.
  if (!existsSync(at('secrets/wrapping-key'))) writeFileSync(at('secrets/wrapping-key'), `w1:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`);
  const price = { input: '1', output: '1' };
  writeFileSync(at('routes.json'), JSON.stringify({ currency: { code: 'USD', minorDigits: 2 }, providers: { own: { kind: 'openai-compatible', endpoint: 'https://models.example/v1', region: 'home-1', credentialRef: 'none' } }, routes: [{ id: 'one', provider: 'own', model: 'one', tier: 'small', price }], tasks: { classify: ['small'] }, defaults: { allowedRoutes: ['one'], budgets: { timeZone: 'UTC', daily: { cost: '1.00' } } } }));
  return { APP_ENV: 'production', STORE: 'sqlite', STORE_PATH: at(`store-${trusted}.db`), HOST: '127.0.0.1', PORT: '0', TRUSTED_PROXIES: 'none', SECRETS_DIR: at('secrets'), SIGNING_KEY_REF: 'file:signing-key.json', WRAPPING_KEY_REF: 'file:wrapping-key', MODEL_PROVIDER: 'own', MODEL_ROUTES: at('routes.json'), MODEL_FIRST_START: 'empty', PACKS_DIR: at('tree/packs'), PACKS_TRUSTED_KEYS: at(trusted), READER_SOCKET: at('reader.sock'), ...over };
}

/** Such a server, as far as its first line that says how the start went. */
async function start(trusted: string, over: Environment = {}): Promise<{ readonly started: boolean; readonly log: string }> {
  const { NODE_TEST_CONTEXT: _context, ...rest } = process.env;
  const child = spawn(process.execPath, [join(repoRoot, 'tools/serve.mjs')], { cwd: repoRoot, env: { ...rest, ...production(trusted, over) }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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
  assert.match(idOf('public.json'), /^[0-9a-f]{16}$/);
  assert.equal((JSON.parse(own) as { keys: { pkcs8: string }[] }).keys.filter(({ pkcs8 }) => pkcs8.length > 40).length, 2, 'the private half is JSON and nothing else');
  if (process.platform !== 'win32') assert.equal(statSync(at('private.json')).mode & 0o777, 0o600);
  for (const [first, second] of [['private.json', 'fresh.json'], ['fresh.json', 'public.json'], ['fresh.json', 'fresh.json']] as const) {
    assert.equal(tool('make-pack-key.mjs', '--private', at(first), '--public', at(second)).status, 1);
    assert.equal(existsSync(at('fresh.json')), false, 'no half of a key is left');
  }
  assert.equal(tool('make-pack-key.mjs', '--public', at('fresh.json')).status, 1, 'the private half has a file of its own');
  assert.deepEqual([readFileSync(at('public.json'), 'utf8'), readFileSync(at('private.json'), 'utf8')], [open, own]);
});

test('a run that fails leaves no half of a key, and the next one makes both', () => {
  assert.equal(tool('make-pack-key.mjs', '--private', at('second.json'), '--public', at('not-there/open.json')).status, 1);
  assert.equal(existsSync(at('second.json')), false);
  const { status, stderr } = tool('make-pack-key.mjs', '--private', at('second.json'), '--public', at('second-public.json'));
  assert.equal(status, 0, stderr);
  assert.notEqual(idOf('second-public.json'), idOf('public.json'));
});

test('a file that holds no key is refused by its name, and nothing of what is in it is said', () => {
  const pkcs8 = 'MARKED-abcdefghijklmnopqrstuvwxyz0123456789';
  for (const [n, text] of [pkcs8, `> npm\n{"keys":[{"alg":"ed25519","pkcs8":"${pkcs8}"}]}`, `{"keys":[{"alg":"${pkcs8}"}]}`, `{"keys":["${pkcs8}"]}`, `{"keys":"${pkcs8}"}`, 'null', `{"keys":[{"alg":"ed25519","kid":"a","pkcs8":"${pkcs8}"},{"alg":"ml-dsa-65","kid":"${pkcs8} ","pkcs8":"x"}]}`].entries()) {
    writeFileSync(at(`bad-${n}.json`), text);
    for (const args of [['--release'], []]) {
      const { status, stdout, stderr } = tool('sign-packs.mjs', ...args, '--root', at('tree'), '--key', at(`bad-${n}.json`));
      assert.equal(status, 1, text);
      assert.doesNotMatch(stdout + stderr, /MARK|npm|TypeError|undefined/);
      assert.match(stderr, /bad-\d\.json holds no keys/);
    }
  }
});

test('a release is not signed without a key of its own, with half of one, or with the development key', () => {
  const before = readFileSync(at('tree/packs/bank/signature.json'), 'utf8');
  const half = JSON.parse(readFileSync(at('private.json'), 'utf8')) as { keys: unknown[] };
  writeFileSync(at('half.json'), JSON.stringify({ keys: half.keys.slice(0, 1) }));
  for (const [args, why] of [[[], /key of its own/], [['--key', DEVELOPMENT], /development key is public/], [['--key', at('half.json')], /one of them is missing/], [['--key', at('private.json')], /--key-id/], [['--key', at('private.json'), '--key-id', '0123456789abcdef'], new RegExp(`its id is ${idOf('public.json')}`)], [['--key', at('none.json')], /no such file/]] as const) {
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
  const signed = signRelease(at('tree'), '--key', at('private.json'), '--key-id', idOf('public.json'));
  assert.equal(signed.status, 0, signed.stderr);
  assert.match(signed.stdout, /signed with test-release-ed25519 and test-release-ml-dsa-65/);
  const first = await start('public.json');
  assert.equal(first.started, true, first.log);
  writeFileSync(at('tree/packs/generic/README.md'), 'changed');
  const { started, log } = await start('public.json');
  assert.equal(started, false);
  assert.match(log, /signature_invalid/);
});

test('production needs a signature in both algorithms where the trusted keys name both', async () => {
  cpSync(join(repoRoot, 'packs/generic/README.md'), at('tree/packs/generic/README.md'));
  const signed = tool('sign-packs.mjs', '--root', at('tree'), '--key', at('half.json'));
  assert.equal(signed.status, 0, signed.stderr);
  const { started, log } = await start('public.json');
  assert.equal(started, false, 'the classical half alone is not enough');
  assert.match(log, /pack signature/);
  assert.equal(signRelease(at('tree'), '--key', at('private.json'), '--key-id', idOf('public.json')).status, 0);
  assert.equal((await start('public.json')).started, true);
});

test('a build that is given signed packs takes them only when each is signed with both halves of the key it was told', () => {
  const [open, tree] = [at('public.json'), at('tree')];
  const check = (id: string | undefined, key = open, root = tree) => tool('sign-packs.mjs', '--check', '--key', key, '--root', root, ...(id === undefined ? [] : ['--key-id', id]));
  assert.equal(signRelease(tree, '--key', at('private.json'), '--key-id', idOf('public.json')).status, 0);
  const good = check(idOf('public.json'));
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /bank: signed with [0-9a-f]{16}\n/);
  assert.match(check(undefined).stderr, /not named with --key-id/);
  assert.match(check(idOf('second-public.json')).stderr, /the key is not/);
  assert.match(check(idOf('second-public.json'), at('second-public.json')).stderr, /signature/);
  assert.match(check(idOf('public.json'), at('private.json')).stderr, /does not hold the public halves/, 'and what is in it is not said');
  writeFileSync(at('one.json'), JSON.stringify({ keys: (JSON.parse(readFileSync(open, 'utf8')) as { keys: unknown[] }).keys.slice(0, 1) }));
  assert.match(check(idOf('public.json'), at('one.json')).stderr, /does not hold the public halves/);
  // The packs of this repository have the signature of development, which is a public key's.
  assert.notEqual(check(idOf('public.json'), open, repoRoot).status, 0);
  mkdirSync(at('bare/packs'), { recursive: true });
  assert.match(check(idOf('public.json'), open, at('bare')).stderr, /there is no pack/);
  assert.equal(tool('sign-packs.mjs', '--root', tree, '--key', at('half.json')).status, 0);
  cpSync(join(repoRoot, 'packs/bank/signature.json'), at('tree/packs/bank/signature.json'));
  assert.notEqual(check(idOf('public.json')).status, 0);
  assert.equal(signRelease(tree, '--key', at('private.json'), '--key-id', idOf('public.json')).status, 0);
});

test('production does not start without a closed place for documents, an empty name is no place, and only one word accepts the risk', async () => {
  for (const [over, why] of [[{ READER_SOCKET: undefined }, /READER_SOCKET must name.*READ_WITHOUT_WALLS=accept/], [{ READER_SOCKET: '' }, /server\.readerSocket/], [{ READER_SOCKET: '  ' }, /server\.readerSocket/], [{ READER_SOCKET: undefined, READ_WITHOUT_WALLS: 'yes' }, /server\.readWithoutWalls/], [{ READ_WITHOUT_WALLS: 'accept' }, /both/]] as const) {
    const { started, log } = await start('public.json', over);
    assert.equal(started, false, JSON.stringify(over));
    assert.match(log, why);
  }
});

test('who accepts that documents are read beside the secrets is told so at every start, and it is on record', async () => {
  const lines: [string, string][] = [];
  const server = await startServer({ config: configFromEnv(production('public.json', { READER_SOCKET: undefined, READ_WITHOUT_WALLS: 'accept' })), hooks: PACK_HOOKS, environment: {}, log: (level, event) => void lines.push([level, event]) });
  try {
    assert.ok(lines.some(([level, event]) => level === 'warn' && event === 'reader.without_walls'), JSON.stringify(lines));
    const { records } = await server.modules.trust.ledger.read(platformScope(), { limit: 100 });
    assert.equal(records.filter(({ body }) => body['type'] === 'reader.without_walls').length, 1);
  } finally {
    await server.stop();
  }
});

test('beside the fixtures of tests, the only private key in this repository is the one that nobody trusts', () => {
  const holds = listFiles(repoRoot).filter((path) => !path.includes('/tests/') && /\.(json|pem|key|mjs|js|ts|ya?ml|sh|env|conf|service|example)$|file$/i.test(path) && existsSync(join(repoRoot, path)) && /"pkcs8"\s*:\s*"[\w-]{40}|BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s+\w{40}/.test(readFileSync(join(repoRoot, path), 'utf8')));
  assert.deepEqual(holds, ['tools/pack-development-key.json']);
  assert.ok(readdirSync(join(repoRoot, 'deploy')).length > 0);
});
