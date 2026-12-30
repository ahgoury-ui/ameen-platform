/**
 * The signing keys as an operator handles them: the tool that makes and changes them, the offline
 * check that holds a ledger against their times, and a server that signs through a service given to it.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalSigningService, createManualClock, cryptoRegistry, platformScope, tenantScope, type SigningServicePort } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { makeSigningKeys, signerFromSecret } from '@ameen/server';
import { createTrust, type LedgerRecord } from '@ameen/trust';
import { makeTree, repoRoot } from './helpers.js';
import { worldOf } from './server-helpers.js';

const run = (cwd: string, tool: string, args: readonly string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(repoRoot, 'tools', tool), ...args], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
};
const HOUR = 3_600_000;
const START = Date.now() - 48 * HOUR;

test('the tool makes a first key, puts a new one in front that begins at a set time, takes one out, and prints the public half; nothing private is printed beside the value itself', (t) => {
  const directory = makeTree(t, {});
  const first = run(directory, 'make-signing-key.mjs', ['--kid', 'ledger-a']);
  assert.equal(first.status, 0, first.stderr);
  writeFileSync(join(directory, 'signing-key'), first.stdout);
  const from = new Date(Math.floor(Date.now() / 1000) * 1000 + 2 * HOUR).toISOString();
  const changed = run(directory, 'make-signing-key.mjs', ['--after', 'signing-key', '--kid', 'ledger-b', '--from', from]);
  assert.equal(changed.status, 0, changed.stderr);
  assert.match(changed.stderr, /ledger-b begins to sign at .*; every server must have this value before then/);
  const file = JSON.parse(changed.stdout) as { keys: { kid: string; pkcs8: string; notBefore?: string; notAfter?: string }[]; earlier: unknown[] };
  assert.deepEqual([...new Set(file.keys.map(({ kid }) => kid))], ['ledger-b', 'ledger-a']);
  assert.ok(file.keys.filter(({ kid }) => kid === 'ledger-b').every(({ notBefore }) => notBefore === from.replace('Z', '.000Z') || notBefore === from));
  assert.ok(file.keys.every(({ pkcs8 }) => !changed.stderr.includes(pkcs8)));
  writeFileSync(join(directory, 'signing-key-2'), changed.stdout);

  const open = run(directory, 'make-signing-key.mjs', ['--public', 'signing-key-2']);
  assert.equal(open.status, 0, open.stderr);
  assert.doesNotMatch(open.stdout, /pkcs8/);
  assert.deepEqual([...new Set((JSON.parse(open.stdout) as { kid: string }[]).map(({ kid }) => kid))], ['ledger-b', 'ledger-a']);

  const retired = run(directory, 'make-signing-key.mjs', ['--retire', 'signing-key-2', '--kid', 'ledger-a', '--at', new Date(Date.now() + 3 * HOUR).toISOString().replace(/\.\d+Z$/, 'Z')]);
  assert.equal(retired.status, 0, retired.stderr);
  // The end lies ahead, an hour after the next key begins: the key goes on signing until then, and has its end.
  const after = JSON.parse(retired.stdout) as { keys: { kid: string; notAfter?: string }[]; earlier: { kid: string }[] };
  assert.deepEqual([[...new Set(after.keys.map(({ kid }) => kid))], after.earlier, after.keys.filter(({ kid }) => kid === 'ledger-a').every(({ notAfter }) => notAfter !== undefined)], [['ledger-b', 'ledger-a'], [], true]);
  assert.match(retired.stderr, /ledger-a signs until .* and is valid up to then/);
  // Taken out now, an hour or two before the next key begins, it would leave a time in which nothing is signed: refused, with that time.
  const hole = run(directory, 'make-signing-key.mjs', ['--retire', 'signing-key-2', '--kid', 'ledger-a']);
  assert.deepEqual([hole.status, hole.stdout], [1, '']);
  assert.match(hole.stderr, /no Ed25519 key of the file could sign from .* until .*, when the next key begins/);
  assert.match(changed.stderr, /make-signing-key: the value is \d+ bytes long/);

  for (const args of [['--after', 'signing-key', '--kid', 'ledger-a'], ['--after', 'signing-key', '--kid', 'ledger-b', '--from', '2020-01-01T00:00:00Z'], ['--after', 'signing-key', '--kid', 'ledger-b', '--from', 'tomorrow'], ['--retire', 'signing-key'], ['--retire', 'signing-key', '--kid', 'ledger-a'], ['--after', 'none'], ['--after', 'signing-key', '--public', 'signing-key']]) {
    const refused = run(directory, 'make-signing-key.mjs', args);
    assert.deepEqual([refused.status, refused.stdout], [1, ''], args.join(' '));
  }
  assert.equal(readFileSync(join(directory, 'signing-key'), 'utf8'), first.stdout, 'the tool writes no file itself');
});

test('the offline check holds an exported ledger against the times of the keys it is given: a checkpoint under a key after its end is NOT VERIFIED, and the same file with the times of the change verifies', async (t) => {
  const clock = createManualClock(START);
  const first = JSON.stringify(makeSigningKeys('ledger-a').map((key) => cryptoRegistry.exportPrivateKey(key)));
  const signer = signerFromSecret(first, { clock });
  const { ledger } = createTrust({ storage: new MemoryStore({ clock }).storage, signer, clock, checkpointEvery: 2 });
  const shop = tenantScope('demo-shop');
  for (let n = 1; n <= 4; n += 1) {
    await ledger.append(shop, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: `rule:${n}`, data: { n }, occurredAt: new Date(clock.now()).toISOString() });
    clock.advance(HOUR);
  }
  const lines: string[] = [];
  for await (const line of ledger.export(shop)) lines.push(line);
  const open = await signer.publicKeys();
  const last = lines.slice(1).map((line) => JSON.parse(line) as LedgerRecord).findLast((record) => record.kind === 'checkpoint');
  assert.ok(last);
  const ended = open.map((key) => ({ ...key, notAfter: new Date(START + 90 * 60_000).toISOString() }));
  const directory = makeTree(t, { 'export.jsonl': `${lines.join('\n')}\n`, 'keys.json': JSON.stringify(open), 'ended.json': JSON.stringify(ended), 'bad.json': JSON.stringify(open.map((key) => ({ ...key, notAfter: 'later' }))) });
  const whole = run(directory, 'verify-ledger.mjs', ['export.jsonl', '--keys', 'keys.json']);
  assert.equal(whole.status, 0, whole.stderr);
  const held = run(directory, 'verify-ledger.mjs', ['export.jsonl', '--keys', 'ended.json']);
  assert.equal(held.status, 1);
  assert.match(held.stderr, /checkpoint_invalid at record \d+: checkpoint: signature_invalid: the ed25519 key ledger-a was no longer valid at/);
  assert.match(held.stderr, /manifest_invalid: .*was no longer valid at/);
  assert.match(held.stderr, /NOT VERIFIED/);
  // A key file whose time cannot be read is no key file: the check cannot be made, which is not "verified".
  assert.equal(run(directory, 'verify-ledger.mjs', ['export.jsonl', '--keys', 'bad.json']).status, 2);
});

test('a server that is given a signing service signs its ledgers through it, and writes no checkpoint while the service is away', async (t) => {
  const inner = createLocalSigningService(makeSigningKeys('outside-1').map((key) => ({ key })));
  const state = { away: false, signed: 0 };
  const service: SigningServicePort = {
    keys: () => inner.keys(),
    async sign(keys, message) {
      if (state.away) throw new Error('connect ECONNREFUSED');
      state.signed += 1;
      return inner.sign(keys, message);
    },
  };
  const world = await worldOf(t, { server: { signing: service } });
  const { ledger } = world.server.modules.trust;
  const checkpoint = await ledger.checkpoint(platformScope());
  assert.match(JSON.stringify(checkpoint.body['signature']), /"kid":"outside-1"/);
  assert.ok(state.signed > 0);
  assert.equal(world.log.some(({ event }) => event === 'trust.signing_key.temporary'), false);
  state.away = true;
  await assert.rejects(ledger.checkpoint(platformScope()), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.UNAVAILABLE);
  state.away = false;
  assert.deepEqual((await ledger.verify(platformScope())).findings, []);
});
