import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust } from '@ameen/trust';
import { makeTree, repoRoot } from './helpers.js';

const TOOL = join(repoRoot, 'tools/verify-ledger.mjs');

/** Runs the tool on the sources, in a directory that holds nothing but the files it is given. */
function verify(cwd: string, args: readonly string[]): { status: number | null; output: string } {
  const run = ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), TOOL, ...args];
  const { status, stdout, stderr } = spawnSync(process.execPath, run, { cwd, encoding: 'utf8' });
  return { status, output: (stdout + stderr).trim() };
}

/** Two tenants write to one store; each ledger is exported to its own file, and the public keys to another. */
async function exported(t: TestContext): Promise<{ directory: string; lines: string[] }> {
  const store = new MemoryStore();
  const keys = availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger-2026' }).privateKey);
  const signer = createLocalSigner(keys);
  const { ledger } = createTrust({ storage: store.storage, signer, checkpointEvery: 3 });
  const files: Record<string, string> = { 'keys.json': JSON.stringify({ keys: await signer.publicKeys() }) };
  const strangers = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' }).privateKey]);
  files['other-keys.json'] = JSON.stringify(await strangers.publicKeys());
  let shop: string[] = [];
  for (const tenant of ['demo-shop', 'demo-hotel']) {
    const scope = tenantScope(tenant);
    for (let n = 1; n <= 7; n += 1) {
      await ledger.append(scope, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: `rule:${n}`, data: { n, tenant }, occurredAt: '2026-12-24T08:00:00.000Z' });
    }
    const lines: string[] = [];
    for await (const line of ledger.export(scope)) lines.push(line);
    files[`${tenant}.jsonl`] = `${lines.join('\n')}\n`;
    if (tenant === 'demo-shop') shop = lines;
  }
  return { directory: makeTree(t, files), lines: shop };
}

const KEYS = ['--keys', 'keys.json'];

test('verify-ledger verifies one tenant\'s export from two files, with no database and no network', async (t) => {
  const { directory } = await exported(t);
  const shop = verify(directory, ['demo-shop.jsonl', ...KEYS, '--ledger', 'tenant/demo-shop']);
  assert.deepEqual(shop, { status: 0, output: 'verify-ledger: VERIFIED tenant/demo-shop, records 1 to 10 (10 records, 3 checkpoints, 0 receipts, 0 purges)' });
  assert.equal(verify(directory, ['demo-hotel.jsonl', ...KEYS]).status, 0);
  // What the tool can reach is what it imports: files, and the verifier. No store, no HTTP, no sockets.
  const imports = [...readFileSync(TOOL, 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ['@ameen/trust', 'node:fs', 'node:readline', 'node:util']);
});

test('verify-ledger finds tamper, reorder, deletion and truncation, each with exit code 1', async (t) => {
  const { directory, lines } = await exported(t);
  const write = (name: string, changed: string[]): string => (writeFileSync(join(directory, name), changed.join('\n')), name);
  const tampered = [...lines];
  tampered[2] = (tampered[2] as string).replace('"n":2', '"n":3');
  const swapped = [...lines];
  [swapped[2], swapped[3]] = [swapped[3] as string, swapped[2] as string];
  const cases: [string, string[], RegExp][] = [
    ['tamper', tampered, /^hash_mismatch at record 2: /m],
    ['reorder', swapped, /^out_of_order at record 2: /m],
    ['deletion', lines.filter((_, index) => index !== 5), /^records_missing at record 6: records 5 to 5 are missing/m],
    ['truncation', lines.slice(0, -3), /^truncated at record 7: the ledger ends at record 7, but it reaches record 10/m],
    ['truncation at a checkpoint', lines.slice(0, 5), /^truncated at record 4: /m],
  ];
  for (const [name, changed, expected] of cases) {
    const { status, output } = verify(directory, [write(`${name}.jsonl`, changed), ...KEYS]);
    assert.equal(status, 1, name);
    assert.match(output, expected, name);
    assert.match(output, /^verify-ledger: NOT VERIFIED tenant\/demo-shop/m, name);
  }
});

test('verify-ledger trusts only the keys it is given', async (t) => {
  const { directory } = await exported(t);
  const wrong = verify(directory, ['demo-shop.jsonl', '--keys', 'other-keys.json']);
  assert.equal(wrong.status, 1);
  assert.match(wrong.output, /^manifest_invalid: /m);
  assert.match(wrong.output, /^checkpoint_invalid at record 4: /m);
  const none = verify(directory, ['demo-shop.jsonl']);
  assert.deepEqual([none.status, none.output], [2, 'verify-ledger: give --keys <file> with the public keys to trust, or --trust-embedded-keys']);
  const embedded = verify(directory, ['demo-shop.jsonl', '--trust-embedded-keys']);
  assert.equal(embedded.status, 0);
  assert.match(embedded.output, /^note: signatures were checked against the keys inside the export/);
});

test('verify-ledger checks which ledger it is and how far it reaches, and reports what it cannot check', async (t) => {
  const { directory, lines } = await exported(t);
  const other = verify(directory, ['demo-shop.jsonl', ...KEYS, '--ledger', 'tenant/demo-hotel']);
  assert.equal(other.status, 1);
  assert.match(other.output, /^wrong_ledger: the export is of tenant\/demo-shop, not of tenant\/demo-hotel/m);
  assert.equal(verify(directory, ['demo-shop.jsonl', ...KEYS, '--min-sequence', '11']).status, 1);
  assert.equal(verify(directory, ['demo-shop.jsonl', ...KEYS, '--min-sequence', '10']).status, 0);
  assert.equal(verify(directory, ['missing.jsonl', ...KEYS]).status, 2);
  assert.equal(verify(directory, ['demo-shop.jsonl', '--keys', 'missing.json']).status, 2);
  assert.equal(verify(directory, [...KEYS]).status, 2);
  writeFileSync(join(directory, 'windows.jsonl'), lines.join('\r\n'));
  assert.equal(verify(directory, ['windows.jsonl', ...KEYS]).status, 0, 'line endings do not matter');
  writeFileSync(join(directory, 'empty.jsonl'), '');
  assert.equal(verify(directory, ['empty.jsonl', ...KEYS]).status, 1);
  const json = verify(directory, ['demo-shop.jsonl', ...KEYS, '--json']);
  assert.deepEqual([json.status, JSON.parse(json.output).ok, JSON.parse(json.output).checkpointedThrough], [0, true, 9]);
});
