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

test('the tool says how long the value is, which is its true length, and warns of one above the limit and of none below it', (t) => {
  // The length of a private ML-DSA-65 key differs between runtimes (54 or 4098 bytes), so nothing here is held against a fixed length.
  const LIMIT = 20_000;
  const directory = makeTree(t, {});
  const held = makeSigningKeys('ledger-now').map((key) => cryptoRegistry.exportPrivateKey(key));
  const earlier = (count: number): unknown[] => Array.from({ length: count }, (_, n) => makeSigningKeys(`ledger-old-${n}`).map((key) => ({ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)), notAfter: '2026-01-01T00:00:00.000Z' }))).flat();
  const tried = (count: number): { bytes: number; stderr: string } => {
    writeFileSync(join(directory, 'signing-key'), JSON.stringify({ keys: held, earlier: earlier(count) }));
    const { status, stdout, stderr } = run(directory, { tool: 'tools/make-signing-key.mjs', args: ['--after', 'signing-key', '--kid', 'ledger-next'] }, '2026-12-30T10:00:00Z');
    assert.equal(status, 0, stderr);
    const [, said = ''] = /make-signing-key: the value is (\d+) bytes long/.exec(stderr) ?? [];
    assert.equal(Number(said), Buffer.byteLength(stdout), 'the length it says is the length of what it printed');
    assert.equal(/WARNING/.test(stderr), Buffer.byteLength(stdout) > LIMIT, `${said} bytes: ${stderr}`);
    return { bytes: Buffer.byteLength(stdout), stderr };
  };
  const short = tried(0);
  assert.ok(short.bytes <= LIMIT, `a value with two keys and no earlier one is ${short.bytes} bytes long`);
  // More earlier keys, until the value is over the limit whatever the form of the keys here.
  let [count, long] = [4, tried(4)];
  while (long.bytes <= LIMIT && count < 1024) [count, long] = [count * 2, tried(count * 2)];
  assert.ok(long.bytes > LIMIT, `${count} earlier keys make ${long.bytes} bytes`);
  assert.match(long.stderr, /WARNING: that is near or over what some secret stores take for one secret \(25 KB in the smallest we know of\)\. Leave out an earlier key/);
});

test('an option that means nothing in the mode it is given with is refused and named, and nothing is printed: --at with --after would otherwise be taken for the beginning of the new key', (t) => {
  const directory = makeTree(t, {});
  const tool = 'tools/make-signing-key.mjs';
  const now = '2027-06-03T14:30:00Z';
  const first = run(directory, { tool, args: ['--kid', 'ledger-a'] }, now);
  assert.equal(first.status, 0, first.stderr);
  writeFileSync(join(directory, 'signing-key'), first.stdout);
  const cases: readonly (readonly [readonly string[], RegExp])[] = [
    [['--after', 'signing-key', '--kid', 'ledger-b', '--at', now], /--at means nothing with --after: it belongs to --retire, where it says when the key ends\. The time for --after is --from/],
    [['--retire', 'signing-key', '--kid', 'ledger-a', '--from', now], /--from means nothing with --retire: it belongs to --after/],
    [['--forget', 'signing-key', '--kid', 'ledger-a', '--at', now], /--at means nothing with --forget/],
    [['--public', 'signing-key', '--kid', 'ledger-a'], /--kid means nothing with --public/],
    [['--kid', 'ledger-c', '--from', now], /--from means nothing where a first key is made/],
  ];
  for (const [args, said] of cases) {
    const refused = run(directory, { tool, args }, now);
    assert.deepEqual([refused.status, refused.stdout], [1, ''], args.join(' '));
    assert.match(refused.stderr, said, args.join(' '));
  }
});

test('a value whose last key has ended: the next key begins at once, because until it began nothing would be signed; a later beginning is refused, and the refusal says what to do', async (t) => {
  const directory = makeTree(t, {});
  const tool = 'tools/make-signing-key.mjs';
  const ended = { keys: makeSigningKeys('ledger-a').map((key) => ({ ...cryptoRegistry.exportPrivateKey(key), notAfter: '2027-06-01T00:00:00.000Z' })), earlier: [] };
  writeFileSync(join(directory, 'signing-key'), JSON.stringify(ended));
  const now = '2027-06-03T14:30:00Z';
  const later = run(directory, { tool, args: ['--after', 'signing-key', '--kid', 'ledger-b', '--from', '2027-06-03T15:30:00Z'] }, now);
  assert.deepEqual([later.status, later.stdout], [1, '']);
  assert.match(later.stderr, /no Ed25519 key of the file could sign from 2027-06-03T14:30:00\.000Z until 2027-06-03T15:30:00\.000Z, when the next key begins: a server would not start then, or would sign nothing\. No key of the file can sign now: leave --from out, and the new key begins at once \(2027-06-03T14:30:00\.000Z\)/);
  const made = run(directory, { tool, args: ['--after', 'signing-key', '--kid', 'ledger-b'] }, now);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stderr, /no key of the value could sign any more, so ledger-b begins to sign at once \(2027-06-03T14:30:00\.000Z\); put this value on every server now/);
  assert.deepEqual(await signsWith(made.stdout, now), ['ledger-b']);
  // The key that ended keeps its public half, so that what it signed goes on verifying.
  const kept = (JSON.parse(made.stdout) as { earlier: { kid: string; pkcs8?: string }[] }).earlier;
  assert.ok(kept.length > 0 && kept.every(({ kid, pkcs8 }) => kid === 'ledger-a' && pkcs8 === undefined));
  assert.match(GUIDE, /begins at once/);
});
