/**
 * What someone can make who knows the format and holds genuine signed material, but not the
 * signing key: each test is one such attempt, and names the single check that has to catch it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, cryptoRegistry, isPlatformError, type JsonObject } from '@ameen/kernel';
import { STATE_NAMESPACE, createLocalSigner, exportLine, purgeMessage, recordDigest, verifyChain, verifyLedgerExport, type LedgerRecord, type PurgeStatement } from '../src/index.js';
import { HOTEL, SHOP, START, appendEntries, codesOf, entry, executedReceipt, exportText, fixture, forgeChain, recordsOf, replaceStored } from './helpers.js';

const LEDGER = `tenant/${SHOP}`;
const digest = (text: string) => cryptoRegistry.hash('sha-256', text);

/** Links and hashes again from `from` on, and leaves every body as it is: genuine statements and signatures stay in place. */
function relink(records: readonly LedgerRecord[], from: number): LedgerRecord[] {
  const out = records.map((record) => structuredClone(record));
  for (let index = from; index < out.length; index += 1) {
    const unhashed = { ...(out[index] as LedgerRecord), previous: (out[index - 1] as LedgerRecord).hash };
    out[index] = { ...unhashed, hash: recordDigest(cryptoRegistry, 'sha-256', unhashed) };
  }
  return out;
}

test('a genuine checkpoint left in place over rewritten records is refused: a checkpoint must sign for the record it follows', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 4);
  await f.ledger.checkpoint(f.shop);
  const records = [...(await f.ledger.read(f.shop)).records];
  const second = records[1] as LedgerRecord;
  const changed = { ...second, body: { ...second.body, subject: 'forged' } };
  records[1] = { ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) };
  const forged = relink(records, 2);
  // Every record hashes and links; the checkpoint's statement and signature are the genuine ones.
  const result = verifyChain(forged, { ledger: LEDGER, firstSequence: 1, lastSequence: 5 }, { trustedKeys: f.keys });
  assert.deepEqual(codesOf(result), ['checkpoint_invalid']);
  assert.equal(result.checkpointedThrough, 0);

  // The same in the store, with the remembered checkpoint deleted, so that this check is the only one left.
  replaceStored(f.stream(), forged);
  f.storage.partition(SHOP).kv.delete(`${STATE_NAMESPACE}\u0000ledger.checkpoint`);
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['checkpoint_invalid']);
});

test('a purge statement signed for another ledger accounts for nothing here', async () => {
  const f = await fixture();
  const at = new Date(START).toISOString();
  const chain = async (statedLedger: string): Promise<LedgerRecord[]> => {
    const anchor = digest('record 2');
    const [third] = forgeChain(LEDGER, [{ body: { type: 'policy.rules.changed' } }], { sequence: 2, hash: anchor });
    const statement: PurgeStatement = { ledger: statedLedger, through: 2, anchor, reason: 'retention', purgedAt: at };
    const signature = await f.signer.sign(purgeMessage(statement));
    return [third as LedgerRecord, ...forgeChain(LEDGER, [{ kind: 'purge', body: { statement, signature } as unknown as JsonObject }], third)];
  };
  const expect = { ledger: LEDGER, firstSequence: 3, lastSequence: 4 };
  assert.deepEqual(codesOf(verifyChain(await chain(LEDGER), expect, { trustedKeys: f.keys })), []);
  assert.deepEqual(codesOf(verifyChain(await chain(`tenant/${HOTEL}`), expect, { trustedKeys: f.keys })), ['purge_invalid', 'unauthorised_gap']);
});

test('a receipt signed for another tenant is not a receipt of this ledger', async () => {
  const f = await fixture();
  const own = await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  const foreign = await f.ledger.writeReceipt(f.hotel, executedReceipt('rcp-1', HOTEL));
  const verify = (receipt: unknown) => verifyChain(forgeChain(LEDGER, [{ kind: 'receipt', body: receipt as JsonObject }]), { ledger: LEDGER, firstSequence: 1, lastSequence: 1 }, { trustedKeys: f.keys });
  assert.deepEqual(codesOf(verify(own)), []);
  // Genuinely signed by the same key, correctly hashed into this tenant's chain.
  assert.deepEqual(codesOf(verify(foreign)), ['receipt_invalid']);
});

test('the first record must start from the genesis digest of its own ledger', () => {
  const expect = { ledger: LEDGER, firstSequence: 1, lastSequence: 2 };
  const parts = [{ body: { n: 1 } }, { body: { n: 2 } }];
  const trustedKeys = [cryptoRegistry.exportPublicKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'k' }).publicKey)];
  assert.deepEqual(codesOf(verifyChain(forgeChain(LEDGER, parts), expect, { trustedKeys })), []);
  // A chain that starts from anything else: the records of another ledger renamed, or an invented start.
  assert.deepEqual(codesOf(verifyChain(forgeChain(LEDGER, parts, { sequence: 0, hash: digest('somewhere else') }), expect, { trustedKeys })), ['broken_link']);
  const renamed = forgeChain(`tenant/${HOTEL}`, parts).map((record) => {
    const unhashed = { ...record, ledger: LEDGER };
    return { ...unhashed, hash: recordDigest(cryptoRegistry, 'sha-256', unhashed) };
  });
  assert.ok(codesOf(verifyChain([renamed[0] as LedgerRecord], { ...expect, lastSequence: 1 }, { trustedKeys })).includes('broken_link'));
});

test('a line of an export says one thing: repeated keys, other spellings and unknown header fields are refused', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 2);
  const lines = await exportText(f, f.shop);
  const check = (changed: string[]) => verifyLedgerExport(changed, { trustedKeys: f.keys });
  assert.deepEqual(check(lines).findings, []);
  const withLine = (index: number, line: string): string[] => lines.map((kept, at) => (at === index ? line : kept));

  // JSON.parse keeps the last of two keys; another reader may show the first.
  const doubled = (lines[1] as string).replace('"body":{', '"body":{"note":"approved by the board"},"body":{');
  assert.deepEqual(JSON.parse(doubled), JSON.parse(lines[1] as string), 'the two lines parse to the same record');
  assert.ok(codesOf(check(withLine(1, doubled))).includes('malformed'));
  assert.ok(codesOf(check(withLine(1, (lines[1] as string).replace('{"ledger"', '{ "ledger"')))).includes('malformed'), 'only the exporter\'s spelling is a record');
  assert.ok(codesOf(check(withLine(1, `${lines[1] as string} `))).includes('malformed'));

  const header = JSON.parse(lines[0] as string) as Record<string, unknown>;
  const unusable = (line: string) => assert.deepEqual(codesOf(check(withLine(0, line))), ['manifest_invalid']);
  unusable(exportLine({ ...header, comment: 'checked by the auditor' }));
  unusable(exportLine({ ...header, manifest: { ...(header['manifest'] as object), comment: 'x' } }));
  unusable((lines[0] as string).replace('"manifest":{', '"manifest":{"ledger":"tenant/demo-hotel"},"manifest":{'));
  // A carriage return before the line feed is the one difference a transfer may add.
  assert.deepEqual(check(lines.map((line) => `${line}\r`)).findings, []);
});

test('line and paragraph separators inside a text do not end a line of an export, and the record hash is the same', async () => {
  const f = await fixture();
  const note = 'first\u2028second\u2029third\rfourth\nfifth';
  await f.ledger.append(f.shop, { ...entry(1), data: { note } });
  const lines = await exportText(f, f.shop);
  assert.equal(lines.length, 3);
  assert.doesNotMatch(lines.join(''), /[\u2028\u2029\r\n]/, 'no character that a line reader could split on');
  const [stored] = (await f.ledger.read(f.shop)).records;
  assert.deepEqual(recordsOf(lines)[0], stored, 'the exported record is the stored one, hash included');
  assert.equal(((recordsOf(lines)[0] as LedgerRecord).body['data'] as { note: string }).note, note);
  assert.deepEqual(verifyLedgerExport(lines.join('\n'), { trustedKeys: f.keys }).findings, []);
});

test('a signature that lacks an algorithm the verifier holds a key for is pointed out', async () => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const classical = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'k-1' });
  const quantum = cryptoRegistry.generateSigningKeyPair('ml-dsa-65', { kid: 'k-1' });
  // The signer vouches for both keys and signs with the classical one only.
  const weak = await fixture({ signer: createLocalSigner([classical.privateKey], { earlier: [cryptoRegistry.exportPublicKey(quantum.publicKey)] }) });
  await appendEntries(weak, weak.shop, 2);
  const result = verifyLedgerExport(await exportText(weak, weak.shop), { trustedKeys: weak.keys });
  assert.equal(result.ok, true, 'it is valid under the default requirement');
  assert.deepEqual(result.notices, ['some signatures carry no ml-dsa-65 signature, although a trusted ml-dsa-65 key was given; the first is on record 3']);
  assert.match((await weak.ledger.verify(weak.shop)).notices.join(), /carry no ml-dsa-65 signature/);

  const both = await fixture({ signer: createLocalSigner([classical.privateKey, quantum.privateKey]) });
  await appendEntries(both, both.shop, 2);
  assert.deepEqual(verifyLedgerExport(await exportText(both, both.shop), { trustedKeys: both.keys }).notices, []);
});

test('a signer with no Ed25519 key is refused when it is made: its own ledger would not verify', () => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const quantum = cryptoRegistry.generateSigningKeyPair('ml-dsa-65', { kid: 'k-1' });
  const classical = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'k-1' });
  assert.throws(() => createLocalSigner([quantum.privateKey]), (error: unknown) => isPlatformError(error) && error.code === ErrorCodes.VALIDATION_FAILED && /Ed25519/.test(error.message));
  // An earlier Ed25519 key does not sign anything new.
  assert.throws(() => createLocalSigner([quantum.privateKey], { earlier: [cryptoRegistry.exportPublicKey(classical.publicKey)] }), (error: unknown) => isPlatformError(error));
  createLocalSigner([classical.privateKey]);
  createLocalSigner([quantum.privateKey, classical.privateKey]);
});
