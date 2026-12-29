/**
 * The commands of the guide about signing keys, run as they are written and in the order the guide
 * gives them, each at the time the guide speaks of: every value they print starts a server, the
 * order the guide warns against is refused, and the tool warns of a value that has grown long.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createManualClock, cryptoRegistry } from '@ameen/kernel';
import { makeSigningKeys, signerFromSecret } from '@ameen/server';
import { makeTree, repoRoot } from './helpers.js';

const GUIDE = readFileSync(join(repoRoot, 'docs/guides/signing.md'), 'utf8').replaceAll('\r\n', '\n');
const COMMANDS = [...GUIDE.matchAll(/^node (tools\/make-signing-key\.mjs) (.+?)(?: > (\S+))?$/gm)].map(([, tool = '', args = '', into]) => ({ tool, args: args.split(' '), into }));

function run(cwd: string, { tool, args }: { tool: string; args: readonly string[] }, now: string): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(repoRoot, tool), ...args, '--now', now], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
}

/** Whoever signs with this value at this time: the key ids of a signature a server makes with it. */
async function signsWith(value: string, at: string): Promise<string[]> {
  const signature = await signerFromSecret(value, { clock: createManualClock(Date.parse(at)) }).sign('a statement');
  return [...new Set([...JSON.stringify(signature).matchAll(/"kid":"([^"]+)"/g)].map(([, kid = '']) => kid))];
}

test('the commands of the guide, in its order and at its times: each value starts a server, the key that signs is the one the guide says, and taking a key out before the next signs is refused', async (t) => {
  assert.deepEqual(COMMANDS.map(({ args }) => args[0]), ['--kid', '--after', '--public', '--after', '--retire', '--forget'], 'the guide gives these commands, in this order');
  const [first, next, open, urgent, retire, forget] = COMMANDS as [typeof COMMANDS[0], typeof COMMANDS[0], typeof COMMANDS[0], typeof COMMANDS[0], typeof COMMANDS[0], typeof COMMANDS[0]];
  const directory = makeTree(t, {});
  const path = (name: string): string => join(directory, name);
  /** Runs a command of the guide and writes what it printed where the guide sends it. */
  const does = (command: typeof first, now: string): string => {
    const { status, stdout, stderr } = run(directory, command, now);
    assert.equal(status, 0, `${command.args.join(' ')}: ${stderr}`);
    assert.ok(command.into, command.args.join(' '));
    writeFileSync(path(command.into), stdout);
    return stdout;
  };
  /** "Put the new value in place of the old one." */
  const inPlace = (): void => renameSync(path('signing-key.next'), path('signing-key'));

  does(first, '2026-12-30T10:00:00Z');
  assert.deepEqual(await signsWith(readFileSync(path('signing-key'), 'utf8'), '2026-12-30T10:00:00Z'), ['ledger-2026-12']);

  // A new key, made a week before it begins.
  const changed = does(next, '2027-05-25T10:00:00Z');
  assert.deepEqual(await signsWith(changed, '2027-05-31T23:59:59Z'), ['ledger-2026-12']);
  assert.deepEqual(await signsWith(changed, '2027-06-01T00:00:00Z'), ['ledger-2027-06']);
  const keys = JSON.parse(does(open, '2027-05-25T10:00:00Z')) as { kid: string; notBefore?: string; notAfter?: string }[];
  assert.doesNotMatch(JSON.stringify(keys), /pkcs8/);
  assert.deepEqual(keys.filter(({ kid }) => kid === 'ledger-2026-12').map(({ notAfter }) => notAfter).at(0), '2027-06-01T01:00:00.000Z', 'the key before stays valid for one hour');
  inPlace();

  // Two days later that key may be in other hands. The next one is made to begin in twenty minutes.
  does(urgent, '2027-06-03T14:10:00Z');
  // Taking the key out before the next one signs, as the guide says not to: refused, with the words the guide gives.
  const early = run(directory, { ...retire, args: retire.args.map((word) => (word === 'signing-key' ? 'signing-key.next' : word)) }, '2027-06-03T14:10:00Z');
  assert.deepEqual([early.status, early.stdout], [1, '']);
  assert.match(early.stderr, /no Ed25519 key of the file could sign from 2027-06-03T14:10:00\.000Z until 2027-06-03T14:30:00\.000Z, when the next key begins/);
  assert.match(GUIDE, /`no Ed25519 key of the file could sign from … until …, when the next key begins`/);
  inPlace();
  assert.deepEqual(await signsWith(readFileSync(path('signing-key'), 'utf8'), '2027-06-03T14:29:59Z'), ['ledger-2027-06']);
  // After that time, with the value that is in place.
  const out = does(retire, '2027-06-03T14:31:00Z');
  assert.deepEqual(await signsWith(out, '2027-06-03T14:31:00Z'), ['ledger-2027-06b']);
  const taken = (JSON.parse(out) as { earlier: { kid: string; notAfter?: string; pkcs8?: string }[] }).earlier.filter(({ kid }) => kid === 'ledger-2027-06');
  assert.ok(taken.length > 0 && taken.every(({ notAfter, pkcs8 }) => notAfter === '2027-06-03T14:00:00.000Z' && pkcs8 === undefined));
  inPlace();

  // Months later nothing the first key signed is kept any more.
  const shorter = does(forget, '2027-09-01T10:00:00Z');
  assert.doesNotMatch(shorter, /ledger-2026-12/);
  assert.ok(shorter.length < out.length);
  assert.deepEqual(await signsWith(shorter, '2027-09-01T10:00:00Z'), ['ledger-2027-06b']);
  assert.equal(existsSync(path('signing-key')), true);
});

test('the tool says how long the value is, and warns of one that some secret stores no longer take', (t) => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return t.skip('without ML-DSA-65 the keys are short, and no value of 8 keys and 32 earlier ones is long');
  const directory = makeTree(t, {});
  const held = makeSigningKeys('ledger-now').map((key) => cryptoRegistry.exportPrivateKey(key));
  const earlier = (count: number): unknown[] => Array.from({ length: count }, (_, n) => makeSigningKeys(`ledger-old-${n}`).map((key) => ({ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)), notAfter: '2026-01-01T00:00:00.000Z' }))).flat();
  const tried = (count: number): { status: number | null; stderr: string } => {
    writeFileSync(join(directory, 'signing-key'), JSON.stringify({ keys: held, earlier: earlier(count) }));
    return run(directory, { tool: 'tools/make-signing-key.mjs', args: ['--after', 'signing-key', '--kid', 'ledger-next'] }, '2026-12-30T10:00:00Z');
  };
  const short = tried(1);
  assert.equal(short.status, 0, short.stderr);
  const [, bytes = ''] = /make-signing-key: the value is (\d+) bytes long/.exec(short.stderr) ?? [];
  assert.ok(Number(bytes) > 5_000 && Number(bytes) < 20_000, bytes);
  assert.doesNotMatch(short.stderr, /WARNING/);
  const long = tried(6);
  assert.equal(long.status, 0, long.stderr);
  assert.match(long.stderr, /WARNING: that is near or over what some secret stores take for one secret \(25 KB in the smallest we know of\)\. Leave out an earlier key/);
});
