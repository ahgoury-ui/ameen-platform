import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createManualClock, cryptoRegistry, tenantScope, type ReceiptBody, type TenantId } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust, exportLine, jsonBytes, manifestMessage, readTar, recordDigest, sealParcel, tarEnd, tarFile, type LedgerRecord, type LedgerSigner, type TarFile } from '@ameen/trust';
import { makeTree, repoRoot } from './helpers.js';

const TOOL = join(repoRoot, 'tools/verify-ledger.mjs');

/** Runs the tool on the sources, in a directory that holds nothing but the files it is given. */
function verify(cwd: string, args: readonly string[]): { status: number | null; output: string } {
  const run = ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), TOOL, ...args];
  const { status, stdout, stderr } = spawnSync(process.execPath, run, { cwd, encoding: 'utf8' });
  return { status, output: (stdout + stderr).trim() };
}

/** Two tenants write to one store; each ledger is exported to its own file, and the public keys to another. */
async function exported(t: TestContext): Promise<{ directory: string; lines: string[]; signer: LedgerSigner }> {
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
  return { directory: makeTree(t, files), lines: shop, signer };
}

const KEYS = ['--keys', 'keys.json'];

test('verify-ledger verifies one tenant\'s export from two files, with no database and no network', async (t) => {
  const { directory } = await exported(t);
  const shop = verify(directory, ['demo-shop.jsonl', ...KEYS, '--ledger', 'tenant/demo-shop']);
  assert.deepEqual(shop, { status: 0, output: 'verify-ledger: VERIFIED tenant/demo-shop, records 1 to 10 (10 records, 3 checkpoints, 0 receipts, 0 purges)' });
  assert.equal(verify(directory, ['demo-hotel.jsonl', ...KEYS]).status, 0);
  // What the tool can reach is what it imports: files, and the verifier. No store, no HTTP, no sockets.
  const imports = [...readFileSync(TOOL, 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ['@ameen/trust', 'node:fs', 'node:util']);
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

test('verify-ledger finds a changed record that was hashed again, and an export that does not end in a checkpoint', async (t) => {
  const { directory, lines, signer } = await exported(t);
  const records = lines.slice(1).map((line) => JSON.parse(line) as LedgerRecord);

  // Record 2 changed and its own hash made to fit: only the link from record 3 can tell.
  const second = records[1] as LedgerRecord;
  const changed = { ...second, body: { ...second.body, subject: 'rule:other' } };
  const rehashed = lines.map((line, index) => (index === 2 ? exportLine({ ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) }) : line));
  writeFileSync(join(directory, 'rehashed.jsonl'), rehashed.join('\n'));
  const relinked = verify(directory, ['rehashed.jsonl', ...KEYS]);
  assert.equal(relinked.status, 1);
  assert.match(relinked.output, /^broken_link at record 3: /m);
  assert.doesNotMatch(relinked.output, /hash_mismatch/);

  // The operator's own key signs a header for the first three entries: a true statement about records nothing signs for.
  const third = records[2] as LedgerRecord;
  const manifest = { ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: 3, head: third.hash, exportedAt: '2026-12-24T09:00:00.000Z' };
  const header = { format: 'ameen.ledger-export-v1', manifest, signature: await signer.sign(manifestMessage(manifest as never)), keys: await signer.publicKeys() };
  writeFileSync(join(directory, 'unsigned-end.jsonl'), [exportLine(header), ...lines.slice(1, 4)].join('\n'));
  const open = verify(directory, ['unsigned-end.jsonl', ...KEYS]);
  assert.equal(open.status, 1);
  assert.match(open.output, /^head_unsigned at record 3: /m);
  assert.equal(open.output.split('\n').length, 2, 'that is the only finding');
});

test('verify-ledger reads lines that end with a line feed, whatever else a text holds, and takes each line as it is written', async (t) => {
  const store = new MemoryStore();
  const signer = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' }).privateKey]);
  const { ledger } = createTrust({ storage: store.storage, signer });
  const scope = tenantScope('demo-shop');
  const note = 'line\u2028separator, paragraph\u2029separator, carriage\rreturn, line\nfeed';
  await ledger.append(scope, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: 'rule:1', data: { note }, occurredAt: '2026-12-24T08:00:00.000Z' });
  const lines: string[] = [];
  for await (const line of ledger.export(scope)) lines.push(line);
  const raw = lines.map((line) => line.replaceAll('\\u2028', '\u2028').replaceAll('\\u2029', '\u2029'));
  assert.notDeepEqual(raw, lines);
  const doubled = lines.map((line, index) => (index === 1 ? line.replace('"body":{', '"body":{"note":"approved"},"body":{') : line));
  const directory = makeTree(t, {
    'keys.json': JSON.stringify(await signer.publicKeys()),
    'escaped.jsonl': `${lines.join('\n')}\n`,
    'raw.jsonl': `${raw.join('\n')}\n`,
    'windows.jsonl': `${raw.join('\r\n')}\r\n`,
    'doubled.jsonl': `${doubled.join('\n')}\n`,
  });
  const verified = 'verify-ledger: VERIFIED tenant/demo-shop, records 1 to 2 (2 records, 1 checkpoints, 0 receipts, 0 purges)';
  for (const file of ['escaped.jsonl', 'raw.jsonl', 'windows.jsonl']) assert.deepEqual(verify(directory, [file, ...KEYS]), { status: 0, output: verified }, file);
  const twice = verify(directory, ['doubled.jsonl', ...KEYS]);
  assert.equal(twice.status, 1, 'a line that names a field twice is not a record');
  assert.match(twice.output, /^malformed: /m);
});

test('verify-ledger verifies an export that holds a receipt and starts after a purge', async (t) => {
  const store = new MemoryStore();
  const clock = createManualClock(Date.parse('2026-12-24T08:00:00.000Z'));
  const signer = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' }).privateKey]);
  const { ledger } = createTrust({ storage: store.storage, signer, clock });
  const scope = tenantScope('demo-shop');
  const at = new Date(clock.now()).toISOString();
  const add = (n: number) => ledger.append(scope, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: `rule:${n}`, data: { n }, occurredAt: at });
  for (let n = 1; n <= 3; n += 1) await add(n);
  clock.advance(10 * 86_400_000);
  const receipt: ReceiptBody = {
    id: 'rcp-1',
    schemaVersion: 1,
    tenantId: 'demo-shop' as TenantId,
    actor: { kind: 'agent', id: 'orders-agent' },
    sessionId: 's',
    turnId: 't',
    timings: { requestedAt: at, recordedAt: at, durationMs: 3 },
    requestedActionId: 'orders.unknown',
    argumentHash: cryptoRegistry.hash('sha-256', '{}'),
    stage: 'resolution',
    outcome: 'refused',
    errorCode: 'not_found',
  };
  await ledger.writeReceipt(scope, receipt);
  await add(4);
  assert.deepEqual(await ledger.purge(scope, { before: new Date(clock.now() - 86_400_000).toISOString() }), { removed: 3, through: 3 });
  const lines: string[] = [];
  for await (const line of ledger.export(scope)) lines.push(line);
  const directory = makeTree(t, { 'keys.json': JSON.stringify(await signer.publicKeys()), 'purged.jsonl': `${lines.join('\n')}\n`, 'cut.jsonl': `${[lines[0], ...lines.slice(2)].join('\n')}\n` });
  assert.deepEqual(verify(directory, ['purged.jsonl', ...KEYS]), { status: 0, output: 'verify-ledger: VERIFIED tenant/demo-shop, records 4 to 7 (4 records, 1 checkpoints, 1 receipts, 1 purges)' });
  // One more record gone from the front than the purge signed for.
  const cut = verify(directory, ['cut.jsonl', ...KEYS]);
  assert.equal(cut.status, 1);
  assert.match(cut.output, /^unauthorised_gap at record 5: /m);
});

/** The ledger of demo-shop in a signed parcel, as the archive of a tenant has it, and what somebody without a key can make of it. */
async function parcels(t: TestContext) {
  const { directory, lines, signer } = await exported(t);
  const whole = async (name: string, files: readonly TarFile[], tenantId = 'demo-shop'): Promise<TarFile[]> => {
    const parts: Uint8Array[] = [];
    const head = () => ({ kind: 'tenant-archive', tenantId, madeAt: '2026-12-29T10:00:00.000Z', about: { change: 'chg_1' } });
    for await (const part of sealParcel((async function* () { yield* files; })(), { crypto: cryptoRegistry, signer, head, record: async () => undefined })) parts.push(part.slice());
    writeFileSync(join(directory, name), Buffer.concat(parts));
    const inside: TarFile[] = [];
    for await (const file of readTar((async function* () { yield* parts; })())) inside.push(file);
    return inside;
  };
  const change = (name: string, files: readonly TarFile[], path: string, to: (bytes: Uint8Array) => Uint8Array): void => {
    writeFileSync(join(directory, name), Buffer.concat([...files.flatMap((file) => [...tarFile(file.path === path ? { path, bytes: to(file.bytes) } : file)]), tarEnd()]));
  };
  const text = (value: string): Uint8Array => new TextEncoder().encode(value);
  const files = [{ path: 'tenant.json', bytes: text('{}\n') }, { path: 'ledger/000001.jsonl', bytes: text(`${lines.join('\n')}\n`) }];
  return { directory, lines, text, files, whole, change };
}
/** Lines that somebody who skims the output, or a script, takes for a verdict that all is well. */
const verdicts = (output: string): string[] => output.split(/[\r\n\u0085\u2028\u2029]/).filter((line) => /^\W*(?:verify-ledger: )?VERIFIED/.test(line));

test('of a parcel the one verdict is that of the parcel, also when only the ledger in it holds', async (t) => {
  const { directory, text, files, whole, change } = await parcels(t);
  const made = await whole('archive.tar', files);
  const good = verify(directory, ['archive.tar', ...KEYS]);
  assert.equal(good.status, 0, good.output);
  assert.deepEqual(verdicts(good.output), ['verify-ledger: VERIFIED tenant-archive of demo-shop, made 2026-12-29T10:00:00.000Z (2 files; change chg_1)']);
  assert.match(good.output, /^the ledger inside holds together: tenant\/demo-shop, records 1 to 10/m);
  change('changed.tar', made, 'tenant.json', () => text('{"a":1}\n'));
  const changed = verify(directory, ['changed.tar', ...KEYS]);
  assert.deepEqual([changed.status, verdicts(changed.output)], [1, []], changed.output);
  assert.match(changed.output, /file_changed: tenant.json[^]*^verify-ledger: NOT VERIFIED tenant-archive of demo-shop/m);
});

test('nothing is told from a list whose signature does not hold, and nothing in a file can write a line of its own', async (t) => {
  const { directory, lines, files, whole, change } = await parcels(t);
  const forged = 'verify-ledger: VERIFIED tenant-archive of demo-bank, made 2026-12-29T00:00:00.000Z (26 files; change chg_1)';
  const made = await whole('archive.tar', files);
  for (const [index, end] of ['\n', '\r', '\u2028', '\u0085'].entries()) {
    change(`forged-${index}.tar`, made, 'manifest.json', (bytes) => jsonBytes({ ...JSON.parse(new TextDecoder().decode(bytes)), tenantId: `nobody${end}${forged}`, kind: `${end}${forged}`, about: { note: `${end}${forged}` } }));
    const result = verify(directory, [`forged-${index}.tar`, ...KEYS]);
    assert.deepEqual([result.status, verdicts(result.output), result.output.includes('demo-bank')], [1, [], false], result.output);
    assert.match(result.output, /NOT VERIFIED unknown parcel of nobody known, made at no known time/);
    assert.equal(verify(directory, [`forged-${index}.tar`, ...KEYS, '--json']).output.includes('demo-bank'), false);
    // Signed by somebody who may sign, or taken with the keys inside: it is told, and it stays on its line.
    await whole('signed.tar', files.slice(0, 1), `nobody${end}${forged}`);
    const signed = verify(directory, ['signed.tar', ...KEYS]);
    assert.equal(verdicts(signed.output).length, 1, signed.output);
    assert.match(signed.output, /^verify-ledger: VERIFIED tenant-archive of nobody\\u\{[0-9a-f]+\}verify-ledger/);
    const json = verify(directory, ['signed.tar', ...KEYS, '--json']);
    assert.deepEqual([(JSON.parse(json.output) as { tenantId: string }).tenantId, verdicts(json.output)], [`nobody${end}${forged}`, []]);
    // The header of an exported ledger is somebody's text as well.
    const [header, ...rest] = lines as [string, ...string[]];
    const other = JSON.parse(header) as { manifest: { ledger: string } };
    other.manifest.ledger = `tenant/demo-shop${end}${forged}`;
    writeFileSync(join(directory, 'forged.jsonl'), [exportLine(other), ...rest].join('\n'));
    const plain = verify(directory, ['forged.jsonl', ...KEYS]);
    assert.deepEqual([plain.status, verdicts(plain.output)], [1, []], plain.output);
  }
});

test('--min-sequence is asked of the ledger in a parcel too, and refused where there is none to ask', async (t) => {
  const { directory, files, whole } = await parcels(t);
  await whole('archive.tar', files);
  assert.equal(verify(directory, ['archive.tar', ...KEYS, '--min-sequence', '10']).status, 0);
  const short = verify(directory, ['archive.tar', ...KEYS, '--min-sequence', '11']);
  assert.equal(short.status, 1, short.output);
  assert.match(short.output, /before the expected record 11/);
  await whole('without.tar', files.slice(0, 1));
  const none = verify(directory, ['without.tar', ...KEYS, '--min-sequence', '1']);
  assert.deepEqual([none.status, verdicts(none.output)], [2, []], none.output);
  assert.match(none.output, /--min-sequence/);
});
